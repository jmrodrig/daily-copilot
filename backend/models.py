"""SQLAlchemy ORM models for the structured records in `schemas.py`.

Column names mirror the Pydantic schemas so rows can be validated with
`schemas.Task.model_validate(row, from_attributes=True)` and friends.

Rows are never removed: `Versioned` models are soft-deleted by setting `deleted_at`
(see `history.soft_delete`), and every change is recorded in the `history` table.
"""

import datetime as dt
import enum
import re

from sqlalchemy import JSON, Enum, ForeignKey, String, UniqueConstraint, false, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from database import Base
from schemas import LinkType, Priority, Status, ViewType


def _str_enum(enum_cls: type[enum.Enum]) -> Enum:
    """Store enums by value (e.g. "in_progress") as plain strings, not native enums."""
    return Enum(
        enum_cls,
        values_callable=lambda members: [member.value for member in members],
        native_enum=False,
        length=32,
    )


# `cli_import` writes "Complete: 40%" into the description; older imports wrote " |  | 40%".
_PERCENT_RE = re.compile(r"(?:Complete:|\|)\s*(\d+(?:\.\d+)?)%")


class Versioned:
    """Mixin for models whose changes are recorded in `history` and that are soft-deleted.

    Soft-deleted rows are hidden from ORM queries unless the query is run with
    `.execution_options(include_deleted=True)`.
    """

    # Fetch server defaults (e.g. `created_at`) on insert so history snapshots are complete.
    __mapper_args__ = {"eager_defaults": True}

    deleted_at: Mapped[dt.datetime | None] = mapped_column(default=None, index=True)


class Space(Versioned, Base):
    """Top-level boundary: every note, folder and task belongs to exactly one space.

    Its files live under `<data_dir>/spaces/<id>/` (see `spaces`).
    """

    __tablename__ = "spaces"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(64))
    # Status -> the statuses a task may move to next -> whether that move asks for a comment (`schemas.StatusFlow`);
    # None or {} allows every move without asking. Rows from before the comment flag hold plain lists of statuses.
    status_flow: Mapped[dict | None] = mapped_column(JSON, default=None)
    # The space's custom task fields: `schemas.CustomFieldDef` dicts. None only for rows from before them.
    custom_fields_schema: Mapped[list[dict] | None] = mapped_column(JSON, default=list)
    # Status -> its "#rrggbb" colour for task pills (`schemas.clean_status_colors`); statuses left out (or None)
    # use the app's defaults.
    status_colors: Mapped[dict | None] = mapped_column(JSON, default=None)
    # Local folders (e.g. `O:\Lawrences Files`, network shares) the Co-pilot agent searches for this space's design
    # data. None only for rows from before them.
    rag_folders: Mapped[list[str] | None] = mapped_column(JSON, default=list)
    # MCP server integrations of the space (`schemas.SpaceMcpSettings`, e.g. `inventor_vault`). None: all defaults.
    mcp_settings: Mapped[dict | None] = mapped_column(JSON, default=None)
    # Where new quick notes / meeting minutes go (`schemas.SpaceDefaultFolders`). None: the built-in defaults.
    default_folders: Mapped[dict | None] = mapped_column(JSON, default=None)
    created_at: Mapped[dt.datetime] = mapped_column(server_default=func.now())

    def __repr__(self) -> str:
        return f"Space(id={self.id!r}, name={self.name!r})"


class FolderMeta(Versioned, Base):
    """What a folder under a space's `content/` stands for: a Project (Epic) and/or Reference Data.

    `path` is relative to `content/`. A project folder is linked to a `Project` row, which
    groups its tasks (and its imported Gantt, when the codes match). Unmarking a folder
    clears the flags but keeps the row, so the link survives being marked again.
    """

    __tablename__ = "folder_meta"
    __table_args__ = (UniqueConstraint("space_id", "path"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id"), index=True)
    path: Mapped[str]
    is_project: Mapped[bool] = mapped_column(default=False)
    is_reference: Mapped[bool] = mapped_column(default=False)
    project_id: Mapped[int | None] = mapped_column(ForeignKey("projects.id"), index=True)

    project: Mapped["Project | None"] = relationship()

    def __repr__(self) -> str:
        return f"FolderMeta(space_id={self.space_id!r}, path={self.path!r})"


class Project(Versioned, Base):
    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    name: Mapped[str]
    description: Mapped[str] = mapped_column(default="")
    # "#rrggbb" for its Gantt bars and pills; None uses the default swatch.
    color: Mapped[str | None] = mapped_column(String(7), default=None)
    active: Mapped[bool] = mapped_column(default=True)
    created_at: Mapped[dt.datetime] = mapped_column(server_default=func.now())

    # passive_deletes="all": a hard delete is refused by the foreign key instead of
    # orphaning the tasks; use `history.soft_delete`.
    tasks: Mapped[list["Task"]] = relationship(back_populates="project", passive_deletes="all")

    def __repr__(self) -> str:
        return f"Project(id={self.id!r}, code={self.code!r})"


class Task(Versioned, Base):
    __tablename__ = "tasks"

    id: Mapped[int] = mapped_column(primary_key=True)
    # None only for rows from before Phase 9; startup moves them into the Default space.
    space_id: Mapped[int | None] = mapped_column(ForeignKey("spaces.id"), index=True)
    project_id: Mapped[int | None] = mapped_column(ForeignKey("projects.id"), index=True)
    title: Mapped[str]
    description: Mapped[str] = mapped_column(default="")
    status: Mapped[Status] = mapped_column(_str_enum(Status), default=Status.TODO)
    priority: Mapped[Priority] = mapped_column(_str_enum(Priority), default=Priority.NORMAL)
    estimate_hours: Mapped[float | None]
    start_date: Mapped[dt.date | None]
    deadline: Mapped[dt.date | None]
    float_days: Mapped[float | None]
    rank: Mapped[float | None]
    is_gantt_task: Mapped[bool] = mapped_column(default=False, index=True)
    is_milestone: Mapped[bool] = mapped_column(default=False)
    # Who is personally working on the task; None means nobody has claimed it. Always the first of
    # `assignees`, kept for older clients and the Gantt.
    assignee: Mapped[str | None] = mapped_column(String(64), default=None)
    # Everyone working on the task, in order. None (or []) only for rows from before multiple assignees,
    # which use `assignee`; see `schemas.Task`. Replace the list rather than mutating it.
    assignees: Mapped[list[str] | None] = mapped_column(JSON, default=list)
    # Free-form labels, e.g. ["welding", "client"]; None only for rows from before Phase 10.
    tags: Mapped[list[str] | None] = mapped_column(JSON, default=list)
    # Discussion on the task, oldest first: `schemas.TaskComment` dicts. None only for rows from before
    # the task panel. Replace the list rather than mutating it, so the change is detected and versioned.
    comments: Mapped[list[dict] | None] = mapped_column(JSON, default=list)
    # Values of the space's custom fields by field id (see `Space.custom_fields_schema`). None only for rows
    # from before custom fields. Like `comments`, replace the dict rather than mutating it.
    custom_fields: Mapped[dict | None] = mapped_column(JSON, default=dict)
    # The note the task was created from or belongs to, relative to the space's `content/`.
    # A task links to at most one note; a note can have many tasks.
    note_path: Mapped[str | None] = mapped_column(default=None, index=True)
    created_at: Mapped[dt.datetime] = mapped_column(server_default=func.now())
    completed_at: Mapped[dt.datetime | None]

    project: Mapped[Project | None] = relationship(back_populates="tasks")
    # No delete cascades: soft-deleting a task soft-deletes its links (see `history.soft_delete`).
    successor_links: Mapped[list["Link"]] = relationship(
        foreign_keys="Link.predecessor_id", back_populates="predecessor", passive_deletes="all"
    )
    predecessor_links: Mapped[list["Link"]] = relationship(
        foreign_keys="Link.successor_id", back_populates="successor", passive_deletes="all"
    )

    @property
    def completion_percent(self) -> float:
        if self.status == Status.DONE:
            return 100.0
        match = _PERCENT_RE.search(self.description or "")
        return min(float(match.group(1)), 100.0) if match else 0.0

    def __repr__(self) -> str:
        return f"Task(id={self.id!r}, title={self.title!r})"


class Link(Versioned, Base):
    """Finish-to-start dependency: `predecessor` must finish before `successor` starts."""

    __tablename__ = "links"
    __table_args__ = (UniqueConstraint("predecessor_id", "successor_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    predecessor_id: Mapped[int] = mapped_column(ForeignKey("tasks.id"), index=True)
    successor_id: Mapped[int] = mapped_column(ForeignKey("tasks.id"), index=True)
    type: Mapped[LinkType] = mapped_column(_str_enum(LinkType), default=LinkType.FINISH_TO_START)
    lag_days: Mapped[float] = mapped_column(default=0)

    predecessor: Mapped[Task] = relationship(
        foreign_keys=[predecessor_id], back_populates="successor_links"
    )
    successor: Mapped[Task] = relationship(
        foreign_keys=[successor_id], back_populates="predecessor_links"
    )

    def __repr__(self) -> str:
        return f"Link({self.predecessor_id!r} -> {self.successor_id!r})"


class TaskNoteLink(Base):
    """Deprecated: many-to-many task-note links, replaced by `Task.note_path` (one note per task).

    Kept so old databases load; `spaces.migrate` moves any rows into `Task.note_path`.
    """

    __tablename__ = "task_note_links"

    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id"), primary_key=True)
    note_path: Mapped[str] = mapped_column(primary_key=True)
    created_at: Mapped[dt.datetime] = mapped_column(server_default=func.now())

    def __repr__(self) -> str:
        return f"TaskNoteLink({self.task_id!r} -> {self.note_path!r})"


class TimeLog(Versioned, Base):
    """Hours logged at the evening check-in. No project means Inbox/overhead time."""

    __tablename__ = "time_logs"

    id: Mapped[int] = mapped_column(primary_key=True)
    date: Mapped[dt.date] = mapped_column(default=dt.date.today, index=True)
    project_id: Mapped[int | None] = mapped_column(ForeignKey("projects.id"), index=True)
    task_id: Mapped[int | None] = mapped_column(ForeignKey("tasks.id"), index=True)
    hours: Mapped[float]
    notes: Mapped[str] = mapped_column(default="")
    created_at: Mapped[dt.datetime] = mapped_column(server_default=func.now())

    project: Mapped[Project | None] = relationship()
    task: Mapped[Task | None] = relationship()

    def __repr__(self) -> str:
        return f"TimeLog(id={self.id!r}, date={self.date!r}, hours={self.hours!r})"


class SavedPrompt(Versioned, Base):
    """A slash command for the Co-pilot chat: typing `command` sends `instruction` to the agent.

    Each space has its own commands. `command` is unique among a space's live prompts only (checked by the
    API), so a deleted command can be created again.
    """

    __tablename__ = "saved_prompts"

    id: Mapped[int] = mapped_column(primary_key=True)
    # Literal 1 = `spaces.DEFAULT_SPACE_ID` (spaces imports this module); rows from before spaces had prompts
    # move into the default space.
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id"), default=1, server_default="1", index=True)
    command: Mapped[str] = mapped_column(String(32), index=True)
    description: Mapped[str] = mapped_column(default="")
    instruction: Mapped[str]
    # Listed in the whiteboard's "Send to assistant" menu.
    whiteboard: Mapped[bool] = mapped_column(default=False, server_default="0")
    created_at: Mapped[dt.datetime] = mapped_column(server_default=func.now())

    def __repr__(self) -> str:
        return f"SavedPrompt(id={self.id!r}, command={self.command!r})"


class TaskView(Versioned, Base):
    """A saved Kanban, Backlog or Gantt view of a space's tasks, listed under TASKS in the sidebar.

    `filters` holds a `schemas.TaskViewFilters` dict (`project_id`, `assignee`).
    """

    __tablename__ = "task_views"

    id: Mapped[int] = mapped_column(primary_key=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id"), index=True)
    name: Mapped[str] = mapped_column(String(64))
    view_type: Mapped[ViewType] = mapped_column(_str_enum(ViewType))
    filters: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[dt.datetime] = mapped_column(server_default=func.now())

    def __repr__(self) -> str:
        return f"TaskView(id={self.id!r}, name={self.name!r}, view_type={self.view_type!r})"


class Person(Versioned, Base):
    """A contact in a space's People directory: a colleague, or an external client or supplier."""

    __tablename__ = "people"

    id: Mapped[int] = mapped_column(primary_key=True)
    space_id: Mapped[int] = mapped_column(ForeignKey("spaces.id"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    email: Mapped[str | None] = mapped_column(String(254), default=None)
    company: Mapped[str | None] = mapped_column(String(128), default=None)
    is_external: Mapped[bool] = mapped_column(default=False)
    avatar_url: Mapped[str | None] = mapped_column(default=None)
    # The app's user: at most one person per space is "me" (see `main._only_me`).
    is_me: Mapped[bool] = mapped_column(default=False, server_default=false())
    # "#rrggbb" for their avatar medallion; None uses the default.
    color: Mapped[str | None] = mapped_column(String(7), default=None)
    created_at: Mapped[dt.datetime] = mapped_column(server_default=func.now())

    def __repr__(self) -> str:
        return f"Person(id={self.id!r}, name={self.name!r})"


class HistoryRecord(Base):
    """One entry in the append-only audit trail: the full state of an entity after a change.

    `entity_id` is the primary key for database rows and the path relative to
    NOTES_DIR for notes. For deletes the snapshot is the last state before deletion.
    """

    __tablename__ = "history"

    id: Mapped[int] = mapped_column(primary_key=True)
    entity_type: Mapped[str] = mapped_column(String(32))
    entity_id: Mapped[str] = mapped_column(index=True)
    action: Mapped[str] = mapped_column(String(16))
    source: Mapped[str] = mapped_column(String(64))
    timestamp: Mapped[dt.datetime] = mapped_column(index=True)
    snapshot: Mapped[dict] = mapped_column(JSON)

    def __repr__(self) -> str:
        return f"HistoryRecord({self.action!r} {self.entity_type}:{self.entity_id})"


import history  # noqa: E402,F401  -- registers the session listeners that write `history`
