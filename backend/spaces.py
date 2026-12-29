"""Spaces: the top-level boundary for notes, folders and tasks.

Each space has its own folder under `<data_dir>/spaces/<space_id>/`:

- `content/`: the free-form folder tree of markdown notes (Confluence-style).
- `templates/`: markdown templates used to scaffold new notes.

Folders under `content/` can be marked as a Project (Epic) and/or Reference Data;
those flags live in the `folder_meta` table (see `models.FolderMeta`).
"""

import json
import logging
import os
import re
import secrets
import shutil
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

import file_layer
from config import get_settings
from history import set_source
from models import FolderMeta, Project, Space, Task, TaskNoteLink
from schemas import FolderNode, InventorVaultMcpSettings, NoteRoot, NoteState, NoteSummary, clean_default_folders, clean_mcp_settings

log = logging.getLogger(__name__)

DEFAULT_SPACE_ID = 1
DEFAULT_SPACE_NAME = "Default"
MIGRATION_SOURCE = "phase9_migration"
SPACES_SOURCE = "desktop"
_CODE_MAX = 32  # `Project.code` length
_TITLE_MAX = 100
# A fenced code block's opening or closing line (CommonMark: up to 3 spaces, then 3+ backticks or tildes).
_FENCE_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")

# Starter templates for a new space's templates/ folder.
DEFAULT_TEMPLATES = {
    "Meeting note.md": (
        "---\ntype: meeting\n---\n# {title}\n\n**Date:** \n**Attendees:** \n\n"
        "## Agenda\n\n- \n\n## Notes\n\n## Decisions\n\n## Action items\n\n- [ ] \n"
    ),
    "Design decision.md": (
        "---\ntype: decision\nstatus: proposed\n---\n# {title}\n\n"
        "## Context\n\n## Options\n\n1. \n\n## Decision\n\n## Consequences\n"
    ),
}


# --- Paths --------------------------------------------------------------------


def spaces_root() -> Path:
    return (get_settings().data_dir / "spaces").resolve()


def space_dir(space_id: int) -> Path:
    return spaces_root() / str(int(space_id))


def content_dir(space_id: int = DEFAULT_SPACE_ID) -> Path:
    return space_dir(space_id) / NoteRoot.CONTENT.value


def templates_dir(space_id: int = DEFAULT_SPACE_ID) -> Path:
    return space_dir(space_id) / NoteRoot.TEMPLATES.value


def root_dir(space_id: int, root: NoteRoot = NoteRoot.CONTENT) -> Path:
    return content_dir(space_id) if root is NoteRoot.CONTENT else templates_dir(space_id)


def normalize_folder(space_id: int, folder: str) -> str:
    """`folder` as a clean posix path relative to content/, refusing anything that escapes it."""
    root = content_dir(space_id).resolve()
    path = (root / folder.strip().strip("/")).resolve()
    if not path.is_relative_to(root) or path == root:
        raise file_layer.NotePathError(f"{folder} is outside the content folder")
    rel = path.relative_to(root).as_posix()
    if any(part.startswith(".") for part in rel.split("/")):
        raise file_layer.NotePathError(f"{folder} is a hidden folder")
    return rel


def ensure_space_dirs(space_id: int) -> None:
    """Create a space's content/ and templates/ folders; a new templates/ gets the starter templates."""
    content_dir(space_id).mkdir(parents=True, exist_ok=True)
    templates = templates_dir(space_id)
    if not templates.exists():
        templates.mkdir(parents=True)
        for name, text in DEFAULT_TEMPLATES.items():
            (templates / name).write_text(text, encoding="utf-8", newline="\n")


# --- Startup migration --------------------------------------------------------


def _has_entries(path: Path) -> bool:
    return path.is_dir() and any(path.iterdir())


def migrate(db: Session) -> None:
    """Bring a pre-Phase 9 install onto Spaces. Safe to run on every startup.

    - Creates the "Default" space (id 1) if there is none.
    - Moves the legacy notes folder (`COPILOT_NOTES_DIR`) to `data/spaces/1/content/`.
      Note paths relative to the root are unchanged, so their history still lines up.
    - Puts tasks without a space into the Default space.
    - Moves the deprecated many-to-many task-note links into `Task.note_path` (a task keeps
      its first link alphabetically if it had several).
    - Creates content/ and templates/ for every space.
    """
    set_source(db, MIGRATION_SOURCE)
    if db.get(Space, DEFAULT_SPACE_ID) is None:
        db.add(Space(id=DEFAULT_SPACE_ID, name=DEFAULT_SPACE_NAME))
        db.flush()

    legacy, target = get_settings().notes_dir, content_dir(DEFAULT_SPACE_ID)
    if legacy.is_dir() and legacy.resolve() != target.resolve():
        if _has_entries(target):
            if _has_entries(legacy):
                log.warning("Not moving %s: %s already has notes. Merge them by hand.", legacy, target)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                target.rmdir()  # empty
            shutil.move(str(legacy), str(target))
            log.info("Moved the notes from %s to %s", legacy, target)

    db.execute(
        update(Task)
        .where(Task.space_id.is_(None))
        .values(space_id=DEFAULT_SPACE_ID)
        .execution_options(synchronize_session=False)
    )
    _migrate_note_links(db)
    db.commit()
    for space in db.scalars(select(Space)).all():
        ensure_space_dirs(space.id)
        _seed_cad_rules(db, space.id)


def _seed_cad_rules(db: Session, space_id: int) -> None:
    """Give a space the default CAD rules note (see `cad_rules.seed_default_rules_note`)."""
    import cad_rules  # imported late: cad_rules imports this module

    try:
        cad_rules.seed_default_rules_note(db, space_id)
    except (OSError, file_layer.FileLayerError):
        log.warning("Could not seed the CAD rules note of space %s", space_id, exc_info=True)


def _migrate_note_links(db: Session) -> None:
    links = db.scalars(select(TaskNoteLink).order_by(TaskNoteLink.task_id, TaskNoteLink.note_path)).all()
    if not links:
        return
    # Soft-deleted tasks are migrated too.
    tasks = db.scalars(
        select(Task).where(Task.id.in_({link.task_id for link in links})).execution_options(include_deleted=True)
    )
    by_id = {task.id: task for task in tasks}
    for link in links:
        task = by_id.get(link.task_id)
        if task is not None and task.note_path is None:
            task.note_path = link.note_path
        db.delete(link)


# --- Spaces -------------------------------------------------------------------


def get_space(db: Session, space_id: int) -> Space | None:
    space = db.get(Space, space_id)
    return space if space is not None and space.deleted_at is None else None


def create_space(db: Session, name: str) -> Space:
    set_source(db, SPACES_SOURCE)
    space = Space(name=name)
    db.add(space)
    db.commit()
    ensure_space_dirs(space.id)
    _seed_cad_rules(db, space.id)
    return space


def get_inventor_vault_settings(db: Session, space_id: int) -> InventorVaultMcpSettings:
    """The space's `Autodesk Inventor & Vault link` settings (the defaults when it has none or doesn't exist)."""
    space = db.get(Space, space_id)
    return clean_mcp_settings(space.mcp_settings if space else None).inventor_vault


def set_inventor_vault_settings(db: Session, space_id: int, settings: InventorVaultMcpSettings) -> Space | None:
    """Replace the space's Inventor & Vault link settings, keeping its other MCP settings."""
    space = get_space(db, space_id)
    if space is None:
        return None
    current = clean_mcp_settings(space.mcp_settings)
    current.inventor_vault = settings
    return update_space(db, space_id, mcp_settings=current.model_dump(mode="json"))


def update_space(db: Session, space_id: int, **changes: Any) -> Space | None:
    """Rename a space and/or set its `status_flow`, `custom_fields_schema`, `status_colors`, `rag_folders`,
    `mcp_settings` and `default_folders` (plain JSON values); `None` if it doesn't exist (or is deleted)."""
    space = get_space(db, space_id)
    if space is None:
        return None
    set_source(db, SPACES_SOURCE)
    for key in ("name", "status_flow", "custom_fields_schema", "status_colors", "rag_folders", "mcp_settings", "default_folders"):
        if key in changes:
            setattr(space, key, changes[key])
    db.commit()
    return space


# --- Folder metadata ----------------------------------------------------------


def folder_metas(db: Session, space_id: int) -> dict[str, FolderMeta]:
    """Folder metadata of a space by path."""
    return {meta.path: meta for meta in db.scalars(select(FolderMeta).where(FolderMeta.space_id == space_id))}


def _project_for_folder(db: Session, path: str) -> Project:
    """The project a newly marked folder stands for: the one with the folder's name as its code
    (e.g. an imported Gantt), unless another folder already claims it; otherwise a new one."""
    name = path.rsplit("/", 1)[-1]
    base = name[:_CODE_MAX]
    taken = set(db.scalars(select(FolderMeta.project_id).where(FolderMeta.project_id.is_not(None))))
    candidate, n = base, 1
    while True:
        project = db.scalars(
            select(Project).where(func.upper(Project.code) == candidate.upper()).execution_options(include_deleted=True)
        ).first()
        if project is None:
            project = Project(code=candidate, name=name)
            db.add(project)
            db.flush()
            return project
        if project.id not in taken and project.deleted_at is None:
            return project
        n += 1
        suffix = f"-{n}"
        candidate = base[: _CODE_MAX - len(suffix)] + suffix


def set_folder_meta(
    db: Session, space_id: int, path: str, *, is_project: bool | None = None, is_reference: bool | None = None
) -> FolderMeta:
    """Mark or unmark a folder as a Project / Reference Data. A project folder is linked to a `Project`."""
    path = normalize_folder(space_id, path)
    if not (content_dir(space_id) / path).is_dir():
        raise FileNotFoundError(f"No folder at {path}")
    set_source(db, SPACES_SOURCE)
    meta = db.scalars(select(FolderMeta).where(FolderMeta.space_id == space_id, FolderMeta.path == path)).first()
    if meta is None:
        meta = FolderMeta(space_id=space_id, path=path, is_project=False, is_reference=False)
        db.add(meta)
    if is_project is not None:
        meta.is_project = is_project
    if is_reference is not None:
        meta.is_reference = is_reference
    if meta.is_project and (meta.project is None or meta.project.deleted_at is not None):
        meta.project = _project_for_folder(db, path)
    db.commit()
    return meta


def project_folder_for(metas: dict[str, FolderMeta], note_path: str) -> FolderMeta | None:
    """The nearest enclosing project folder of a note (path relative to content/)."""
    parts = note_path.strip("/").split("/")[:-1]
    for i in range(len(parts), 0, -1):
        meta = metas.get("/".join(parts[:i]))
        if meta is not None and meta.is_project:
            return meta
    return None


def _under(path: str, prefix: str) -> bool:
    return path == prefix or path.startswith(f"{prefix}/")


def _folder_metas_under(db: Session, space_id: int, prefix: str) -> list[FolderMeta]:
    """Folder metadata (soft-deleted rows included: they still hold their path) of `prefix` and below."""
    metas = db.scalars(
        select(FolderMeta).where(FolderMeta.space_id == space_id).execution_options(include_deleted=True)
    )
    return [meta for meta in metas if _under(meta.path, prefix)]


def _tasks_linked_under(db: Session, space_id: int, prefix: str) -> list[Task]:
    """Tasks of the space (soft-deleted ones included) linked to the note `prefix` or to a note
    in the folder `prefix`."""
    tasks = db.scalars(
        select(Task)
        .where(Task.space_id == space_id, Task.note_path.is_not(None))
        .execution_options(include_deleted=True)
    )
    return [task for task in tasks if _under(task.note_path, prefix)]


CHAT_HISTORY_FILE = "chat_history.json"


def _update_chat_history_paths(space_id: int, transform: Callable[[str], str | None]) -> None:
    """Map the `linkedNotes` of the space's saved conversations through `transform` (None drops a link).

    A conversation whose links change gets a newer `updatedAt`, so clients adopt the server's copy.
    """
    history_file = space_dir(space_id) / CHAT_HISTORY_FILE
    if not history_file.is_file():
        return
    try:
        data = json.loads(history_file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    threads = data.get("threads") if isinstance(data, dict) else None
    if not isinstance(threads, list):
        return
    changed = False
    for thread in threads:
        if not isinstance(thread, dict) or not isinstance(thread.get("linkedNotes"), list):
            continue
        links = thread["linkedNotes"]
        updated: list[str] = []
        for path in links:
            new = transform(path) if isinstance(path, str) else None
            if new and new.strip() and new not in updated:
                updated.append(new)
        if updated != links:
            thread["linkedNotes"] = updated
            try:
                previous = int(thread.get("updatedAt") or 0)
            except (TypeError, ValueError):
                previous = 0
            thread["updatedAt"] = max(int(time.time() * 1000), previous + 1)
            changed = True
    if not changed:
        return
    tmp_file = history_file.with_name(f"chat_history.{secrets.token_hex(4)}.tmp")
    try:
        tmp_file.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp_file, history_file)
    except OSError:
        log.warning("Could not update the linked notes in %s", history_file, exc_info=True)
        tmp_file.unlink(missing_ok=True)


def relocate(db: Session, space_id: int, old: str, new: str) -> None:
    """After a note or folder moved from `old` to `new` (relative to content/), move its folder
    metadata (Project / Reference Data flags) and its notes' task links along with it."""
    set_source(db, SPACES_SOURCE)
    # Leftovers at the destination (from a folder deleted outside the app) would clash.
    for meta in _folder_metas_under(db, space_id, new):
        db.delete(meta)
    db.flush()
    for meta in _folder_metas_under(db, space_id, old):
        meta.path = new + meta.path[len(old):]

    for task in _tasks_linked_under(db, space_id, old):
        task.note_path = new + task.note_path[len(old):]
    _relocate_rules_note(db, space_id, old, new)
    _relocate_default_folders(db, space_id, old, new)
    db.commit()
    _update_chat_history_paths(space_id, lambda p: new + p[len(old):] if _under(p, old) else p)


def _relocate_rules_note(db: Session, space_id: int, old: str, new: str) -> None:
    """Keep the linked CAD rules note pointing at its note when it (or a folder holding it) is moved or renamed."""
    space = db.get(Space, space_id)
    if space is None or not space.mcp_settings:
        return
    mcp = clean_mcp_settings(space.mcp_settings)
    linked = mcp.inventor_vault.rules_note_path
    if _under(linked, old):
        mcp.inventor_vault.rules_note_path = new + linked[len(old):]
        space.mcp_settings = mcp.model_dump(mode="json")


def _relocate_default_folders(db: Session, space_id: int, old: str, new: str) -> None:
    """Keep the space's quick-note / meeting-minutes folders pointing at their folder when it (or a folder holding it)
    is moved or renamed. The built-in defaults (`Inbox`, `Meetings`) count too: renaming `Inbox` stores the new name."""
    space = db.get(Space, space_id)
    if space is None or not old:
        return
    folders = clean_default_folders(space.default_folders)
    changed = False
    for key in ("quick_notes", "meeting_notes"):
        folder = getattr(folders, key)
        if folder and _under(folder, old):
            setattr(folders, key, new + folder[len(old):])
            changed = True
    if changed:
        space.default_folders = folders.model_dump(mode="json")


def forget(db: Session, space_id: int, path: str) -> None:
    """After a note or folder was deleted, drop its folder metadata and unlink its notes' tasks.

    The tasks and a project folder's project are kept; marking a folder of the same name as a
    Project again links it back to that project.
    """
    set_source(db, SPACES_SOURCE)
    for meta in _folder_metas_under(db, space_id, path):
        db.delete(meta)
    for task in _tasks_linked_under(db, space_id, path):
        task.note_path = None
    db.commit()
    _update_chat_history_paths(space_id, lambda p: None if _under(p, path) else p)


def reference_folders(db: Session, space_id: int) -> list[str]:
    return sorted(path for path, meta in folder_metas(db, space_id).items() if meta.is_reference)


# --- Tree ---------------------------------------------------------------------


def note_title(content: str) -> str:
    """The first non-blank line of a note outside fenced code blocks (widgets such as ```listen), without heading
    marks; "(empty note)" when there is none."""
    line, fence = "(empty note)", None
    for raw in content.splitlines():
        opening = _FENCE_RE.match(raw)
        if fence is not None:
            marker = opening.group(1) if opening else ""
            if marker[:1] == fence[0] and len(marker) >= len(fence) and not opening.group(2).strip():
                fence = None  # its closing fence
            continue
        if opening:
            fence = opening.group(1)
            continue
        if raw.strip():
            line = raw.strip()
            break
    line = line.lstrip("#").strip() or line
    return line if len(line) <= _TITLE_MAX else line[: _TITLE_MAX - 1] + "…"


def note_summary(path: str, root: Path) -> NoteSummary:
    """Display title: front-matter `title`, else the first line, else the file name."""
    state = NoteState.PUBLISHED
    try:
        note = file_layer.read_note(path, notes_dir=root)
        title = str(note["frontmatter"].get("title") or "").strip() or note_title(note["content"])
        raw_state = str(note["frontmatter"].get("state") or "").strip().lower()
        state = NoteState.DRAFT if raw_state == NoteState.DRAFT.value else NoteState.PUBLISHED
    except (file_layer.FileLayerError, OSError, UnicodeDecodeError):
        title = ""
    if not title or title == "(empty note)":
        title = path.rsplit("/", 1)[-1].removesuffix(file_layer.NOTE_SUFFIX)
    return NoteSummary(path=path, title=title, state=state)


def _sort_key(name: str) -> tuple[str, str]:
    return (name.lower(), name)


# A folder's custom order of its notes and sub-folders (drag and drop in the tree), as a JSON list of names.
ORDER_FILE = ".order.json"


def read_order(folder: Path) -> dict[str, int]:
    """`{name: index}` from the folder's order file; empty when it is missing or invalid."""
    try:
        names = json.loads((folder / ORDER_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(names, list):
        return {}
    order: dict[str, int] = {}
    for name in names:
        if isinstance(name, str):
            order.setdefault(name, len(order))
    return order


def write_order(folder: Path, names: list[str]) -> None:
    """Save the custom order of a folder's entries; entries left out sort after these, by name."""
    (folder / ORDER_FILE).write_text(json.dumps(names, ensure_ascii=False, indent=2), encoding="utf-8")


def build_tree(space_id: int, metas: dict[str, FolderMeta]) -> FolderNode:
    """The content/ folder tree, empty folders included; hidden files and folders are skipped."""
    root_path = content_dir(space_id)

    def walk(folder: Path, rel: str) -> FolderNode:
        meta = metas.get(rel)
        node = FolderNode(
            name=folder.name if rel else "",
            path=rel,
            is_project=bool(meta and meta.is_project),
            is_reference=bool(meta and meta.is_reference),
            project_id=meta.project_id if meta and meta.is_project else None,
        )
        try:
            order = read_order(folder)
            entries = sorted(
                folder.iterdir(), key=lambda p: (order.get(p.name, float("inf")), *_sort_key(p.name))
            )
        except OSError:
            return node
        for entry in entries:
            if entry.name.startswith("."):
                continue
            child = f"{rel}/{entry.name}" if rel else entry.name
            if entry.is_dir():
                node.folders.append(walk(entry, child))
            elif entry.is_file() and entry.suffix.lower() == file_layer.NOTE_SUFFIX:
                node.notes.append(note_summary(child, root_path))
        return node

    return walk(root_path, "") if root_path.is_dir() else FolderNode(name="", path="")


def list_templates(space_id: int) -> list[NoteSummary]:
    """The templates of a space, titled by file name (their first line is usually a `{title}` placeholder)."""
    root = templates_dir(space_id)
    if not root.is_dir():
        return []
    paths = file_layer.list_notes("**/*.md", notes_dir=root)
    return [
        NoteSummary(path=p, title=p.removesuffix(file_layer.NOTE_SUFFIX))
        for p in sorted(paths, key=_sort_key)
        if not any(part.startswith(".") for part in p.split("/"))
    ]
