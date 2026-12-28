"""CAD rules: what the Co-pilot has learned about how a space models in Inventor, kept as a note.

Rules live only in Daily Copilot, in one Markdown note per space: by default `CAD Rules/Autodesk Inventor CAD Rules.md`
(seeded when a space is created or migrated, in a `CAD Rules/` folder marked as Reference Data so every chat reads it),
or any other note the space links in its Autodesk Inventor & Vault settings (`rules_note_path`). New rules come from
`propose_cad_rule`, which ALWAYS goes through an edit card the user approves, in every access mode.
"""

from pathlib import Path

from sqlalchemy.orm import Session

import file_layer
import spaces
from schemas import DEFAULT_CAD_RULES_NOTE_PATH, AccessMode, ProposedEdit

CAD_RULES_FOLDER = "CAD Rules"
DEFAULT_RULES_NOTE = DEFAULT_CAD_RULES_NOTE_PATH
DEFAULT_RULES_TITLE = "Autodesk Inventor CAD Rules"
SEED_SOURCE = "cad_rules_seed"
RULE_TAGS = ["cad", "inventor", "vault"]

DEFAULT_RULES_BODY = f"""# {DEFAULT_RULES_TITLE}

Rules the Co-pilot follows when it works with Autodesk Inventor in this space: naming, parameters, iProperties,
modelling and drawing conventions. Edit this note by hand, or approve the rules the Co-pilot proposes after it inspects
your CAD files (CAD mode with `/vault-learn` or `/learn-cad`).
"""


def ensure_cad_rules_folder(db: Session, space_id: int) -> Path:
    """Create `<space>/content/CAD Rules/` and mark it as Reference Data; returns the folder."""
    folder = spaces.content_dir(space_id) / CAD_RULES_FOLDER
    folder.mkdir(parents=True, exist_ok=True)
    meta = spaces.folder_metas(db, space_id).get(CAD_RULES_FOLDER)
    if meta is None or not meta.is_reference:
        spaces.set_folder_meta(db, space_id, CAD_RULES_FOLDER, is_reference=True)
    return folder


def _write_default_note(space_id: int) -> bool:
    """Write the default rules note unless it exists; True if it was written."""
    root = spaces.content_dir(space_id)
    if (root / DEFAULT_RULES_NOTE).is_file():
        return False
    frontmatter = {"title": DEFAULT_RULES_TITLE, "type": "cad-rule", "state": "published", "tags": list(RULE_TAGS)}
    return file_layer.write_note(
        DEFAULT_RULES_NOTE, DEFAULT_RULES_BODY, frontmatter, AccessMode.WRITE_DIRECTLY, notes_dir=root, source=SEED_SOURCE
    )


def seed_default_rules_note(db: Session, space_id: int) -> bool:
    """Seed `CAD Rules/Autodesk Inventor CAD Rules.md` (Reference Data) in a space that has no `CAD Rules/` folder yet.
    A space that already has the folder is left alone, so a rules note the user deleted stays deleted. True if seeded."""
    if (spaces.content_dir(space_id) / CAD_RULES_FOLDER).exists():
        return False
    ensure_cad_rules_folder(db, space_id)
    return _write_default_note(space_id)


def ensure_rules_note(db: Session, space_id: int) -> tuple[str, bool]:
    """Make sure the default rules note exists and its folder is Reference Data; (path, created)."""
    ensure_cad_rules_folder(db, space_id)
    return DEFAULT_RULES_NOTE, _write_default_note(space_id)


def build_cad_rule_proposal(
    root: str | Path,
    topic: str,
    rule_title: str,
    rule_body: str,
    evidence_files: list[str] | None = None,
    target_note_path: str | None = None,
) -> ProposedEdit:
    """A `ProposedEdit` that adds a rule to the CAD rules note (`target_note_path`: any note of the space; default
    `CAD Rules/Autodesk Inventor CAD Rules.md`). Never writes: the user approves the diff card, whatever the chat's
    access mode. The rule is appended to the note as a new section."""
    if not rule_title.strip() or not rule_body.strip():
        raise ValueError("A rule needs a title and a body")
    root = Path(root)
    try:
        rel = file_layer.resolve_note_path(target_note_path or DEFAULT_RULES_NOTE, root).relative_to(root.resolve()).as_posix()
    except (file_layer.FileLayerError, ValueError) as exc:
        raise ValueError(f"Bad CAD rules note path: {target_note_path}") from exc

    evidence = [e.strip() for e in evidence_files or [] if isinstance(e, str) and e.strip()]
    section = f"## {rule_title.strip()}\n\n"
    if topic.strip():
        section += f"*Topic: {topic.strip()}*\n\n"
    section += rule_body.strip()
    if evidence:
        section += "\n\n**Evidence (inspected files):**\n" + "\n".join(f"- `{e}`" for e in evidence)

    try:
        current = file_layer.read_note(rel, notes_dir=root)
    except FileNotFoundError:
        current = None
    if current is None:
        title = DEFAULT_RULES_TITLE if rel == DEFAULT_RULES_NOTE else rel.rsplit("/", 1)[-1].removesuffix(file_layer.NOTE_SUFFIX)
        frontmatter = {"title": title, "type": "cad-rule", "state": "published", "tags": list(RULE_TAGS)}
        return ProposedEdit(
            path=rel,
            content=f"# {title}\n\n{section}\n",
            frontmatter=frontmatter,
            previous_content=None,
            previous_frontmatter=None,
            base_hash=None,
        )
    return ProposedEdit(
        path=rel,
        content=current["content"].rstrip() + f"\n\n{section}\n",
        frontmatter=dict(current["frontmatter"]),
        previous_content=current["content"],
        previous_frontmatter=current["frontmatter"],
        base_hash=file_layer.note_hash(rel, notes_dir=root),
    )
