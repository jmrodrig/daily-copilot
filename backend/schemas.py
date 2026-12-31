"""Shared Pydantic models for the Daily Co-Pilot data model.

Structured records (projects, tasks, links, captures, people) are stored in SQLite;
notes and emails live as markdown files with YAML front-matter (see `file_layer`).
"""

import re
from datetime import date, datetime
from enum import Enum
from typing import Any, ClassVar, Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_serializer, model_validator


class AccessMode(str, Enum):
    """How much freedom the agent has when changing a note."""

    READ_ONLY = "read_only"
    ASK_FIRST = "ask_first"
    WRITE_DIRECTLY = "write_directly"


class Status(str, Enum):
    BACKLOG = "backlog"
    TODO = "todo"
    IN_PROGRESS = "in_progress"
    IN_REVIEW = "in_review"
    BLOCKED = "blocked"
    DONE = "done"
    # Put away: hidden from the task views and lists unless asked for (`include_archived`).
    ARCHIVED = "archived"


class Priority(str, Enum):
    LOW = "low"
    NORMAL = "normal"
    HIGH = "high"
    URGENT = "urgent"


class CaptureSource(str, Enum):
    MOBILE = "mobile"
    SHARE_SHEET = "share_sheet"
    DESKTOP = "desktop"
    EMAIL = "email"


class LinkType(str, Enum):
    FINISH_TO_START = "finish_to_start"


def clean_tags(value: Any) -> list[str]:
    """Tags: stripped, blanks and duplicates dropped, order kept (None means no tags).

    A single string (e.g. hand-written front-matter `tags: urgent`) counts as one tag.
    """
    if value is None:
        return []
    if isinstance(value, str):
        value = [value]
    return list(dict.fromkeys(tag.strip() for tag in value if isinstance(tag, str) and tag.strip()))


# A task's `assignee` (and each of its `assignees`) is at most this long, like a person's name.
ASSIGNEE_MAX_LENGTH = 64


def clean_assignees(value: Any) -> list[str]:
    """Assignees: stripped, blanks and duplicates dropped, order kept (None means nobody).

    A single string counts as one assignee. Names longer than `ASSIGNEE_MAX_LENGTH` are rejected.
    """
    if value is None:
        return []
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, (list, tuple)):
        raise ValueError("assignees must be a list of names")
    names = [name.strip() for name in value if isinstance(name, str) and name.strip()]
    if any(len(name) > ASSIGNEE_MAX_LENGTH for name in names):
        raise ValueError(f"assignee names must be at most {ASSIGNEE_MAX_LENGTH} characters")
    return list(dict.fromkeys(names))


def sync_sent_assignees(model: BaseModel) -> None:
    """In a create or PATCH body, keep `assignee` (the first assignee, for older clients and the Gantt)
    and `assignees` in step: `assignees` wins when sent, otherwise a sent `assignee` becomes the only
    assignee. The derived field is marked as sent, so `model_dump(exclude_unset=True)` carries both."""
    sent = model.model_fields_set
    if "assignees" in sent:
        model.__dict__["assignees"] = model.assignees or []
        model.__dict__["assignee"] = model.assignees[0] if model.assignees else None
        sent.add("assignee")
    elif "assignee" in sent:
        model.__dict__["assignees"] = [model.assignee] if model.assignee else []
        sent.add("assignees")


# A colour as stored for projects and dropdown options: "#rrggbb", lower case.
HEX_COLOR = r"#[0-9a-f]{6}"


def clean_color(value: Any) -> str | None:
    """`value` as a stored colour: a "#rrggbb" (or "#rgb") hex string, lower-cased; blank or None means none."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, str):
        color = value.strip().lower()
        if re.fullmatch(r"#[0-9a-f]{3}", color):
            color = "#" + "".join(c * 2 for c in color[1:])
        if re.fullmatch(HEX_COLOR, color):
            return color
    raise ValueError("colors must be hex codes like #3b82f6")


class Project(BaseModel):
    id: int | None = None
    code: str = Field(min_length=1, description="Project number, e.g. C7801")
    name: str
    description: str = ""
    color: str | None = Field(default=None, description='"#rrggbb"; None uses the default swatch')
    active: bool = True
    created_at: datetime | None = None


class ProjectUpdate(BaseModel):
    """`PUT /api/projects/{id}`: rename a project or change its description or colour. Unsent fields are kept."""

    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    color: str | None = Field(default=None, description='"#rrggbb"; null (or blank) goes back to the default swatch')

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str | None) -> str:
        if value is None or not value.strip():
            raise ValueError("name must not be blank")
        return value.strip()

    @field_validator("description")
    @classmethod
    def _description_not_null(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("cannot be null")
        return value

    @field_validator("color", mode="before")
    @classmethod
    def _clean_color(cls, value: Any) -> str | None:
        return clean_color(value)


class Subtask(BaseModel):
    id: int | None = None
    task_id: int | None = None
    title: str = Field(min_length=1)
    status: Status = Status.TODO
    estimate_hours: float | None = Field(default=None, ge=0)
    deadline: date | None = None
    rank: float | None = None
    completed_at: datetime | None = None


class TaskComment(BaseModel):
    """One comment in a task's discussion, as stored in `Task.comments`."""

    id: str = Field(description="Random hex id, unique within the task")
    author: str | None = Field(default=None, max_length=64)
    text: str = Field(min_length=1)
    created_at: datetime
    updated_at: datetime | None = Field(default=None, description="Set when the text was edited")


def clean_comments(value: Any) -> list[dict]:
    """Stored comments that parse; None (rows from before the task panel) means none."""
    comments = []
    for raw in value or []:
        try:
            comments.append(TaskComment.model_validate(raw))
        except ValueError:
            continue
    return comments


class TaskCommentIn(BaseModel):
    """`POST /api/tasks/{id}/comments` and `PATCH /api/tasks/{id}/comments/{comment_id}`."""

    text: str = Field(min_length=1, max_length=50_000)
    author: str | None = Field(default=None, max_length=64, description="Ignored when editing")

    @field_validator("text")
    @classmethod
    def _text_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("text must not be blank")
        return value.strip()

    @field_validator("author")
    @classmethod
    def _blank_is_anonymous(cls, value: str | None) -> str | None:
        return (value.strip() or None) if value is not None else None


class Task(BaseModel):
    id: int | None = None
    space_id: int | None = None
    project_id: int | None = None
    title: str = Field(min_length=1)
    description: str = ""
    status: Status = Status.TODO
    priority: Priority = Priority.NORMAL
    estimate_hours: float | None = Field(default=None, ge=0)
    start_date: date | None = Field(default=None, description="Planned start from the Gantt")
    deadline: date | None = None
    float_days: float | None = Field(default=None, description="Schedule float from the Gantt")
    rank: float | None = None
    is_gantt_task: bool = Field(default=False, description="True for shop floor Gantt tasks")
    is_milestone: bool = Field(default=False, description="Zero-duration Gantt event")
    assignee: str | None = Field(
        default=None, description="Who has claimed the task (the first of `assignees`); None if unclaimed"
    )
    assignees: list[str] = Field(default_factory=list, description="Everyone working on the task, in order")
    tags: list[str] = Field(default_factory=list)
    note_path: str | None = Field(default=None, description="The linked note, relative to content/")
    comments: list[TaskComment] = Field(default_factory=list, description="Oldest first")
    custom_fields: dict[str, Any] = Field(default_factory=dict, description="Custom field id -> value")
    subtasks: list[Subtask] = Field(default_factory=list)
    created_at: datetime | None = None
    completed_at: datetime | None = None

    @field_validator("tags", mode="before")
    @classmethod
    def _clean_tags(cls, value: Any) -> list[str]:
        return clean_tags(value)

    @field_validator("assignees", mode="before")
    @classmethod
    def _clean_assignees(cls, value: Any) -> list[str]:
        return clean_assignees(value)

    @model_validator(mode="after")
    def _sync_assignees(self) -> "Task":
        """Rows from before multiple assignees only have `assignee`."""
        if self.assignees:
            self.__dict__["assignee"] = self.assignees[0]
        elif self.assignee:
            self.__dict__["assignees"] = [self.assignee]
        return self

    @field_validator("comments", mode="before")
    @classmethod
    def _clean_comments(cls, value: Any) -> list[TaskComment]:
        return clean_comments(value)

    @field_validator("custom_fields", mode="before")
    @classmethod
    def _none_is_empty(cls, value: Any) -> dict[str, Any]:
        return value or {}


class TaskUpdate(BaseModel):
    """`PATCH /api/tasks/{id}`: only the fields sent are changed; `assignee: null` (or `assignees: []`) unclaims.

    `assignees` replaces everyone on the task; `assignee` alone makes that person the only assignee.
    """

    assignee: str | None = Field(default=None, max_length=ASSIGNEE_MAX_LENGTH)
    assignees: list[str] | None = Field(default=None, description="Replaces the task's assignees; [] or null clears them")
    status: Status | None = None
    title: str | None = Field(default=None, min_length=1, max_length=500)
    description: str | None = None
    priority: Priority | None = None
    project_id: int | None = Field(default=None, description="null removes the task from its project")
    start_date: date | None = None
    deadline: date | None = None
    tags: list[str] | None = Field(default=None, description="Replaces the task's tags; [] or null clears them")
    note_path: str | None = Field(default=None, description="Links the task to a note (relative to content/); null unlinks")
    custom_fields: dict[str, Any] | None = Field(
        default=None,
        description="Merged into the task's custom fields (see `Space.custom_fields_schema`); a null value clears that field",
    )
    is_gantt_task: bool | None = Field(default=None, description="True for shop floor Gantt tasks")
    is_milestone: bool | None = Field(default=None, description="Zero-duration Gantt event")

    @field_validator("assignee")
    @classmethod
    def _blank_is_unassigned(cls, value: str | None) -> str | None:
        return (value.strip() or None) if value is not None else None

    @field_validator("assignees", mode="before")
    @classmethod
    def _clean_assignees(cls, value: Any) -> list[str]:
        return clean_assignees(value)

    @field_validator("tags")
    @classmethod
    def _clean_tags(cls, value: list[str] | None) -> list[str]:
        return clean_tags(value)

    @model_validator(mode="after")
    def _sync_assignees(self) -> "TaskUpdate":
        sync_sent_assignees(self)
        return self

    @field_validator("status", "title", "description", "priority", "custom_fields", "is_gantt_task", "is_milestone")
    @classmethod
    def _not_null(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("cannot be null")
        return value

    @field_validator("title")
    @classmethod
    def _title_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("title must not be blank")
        return value.strip()


class Link(BaseModel):
    """Dependency between two tasks, e.g. a design task feeding a shop floor task."""

    id: int | None = None
    predecessor_id: int
    successor_id: int
    type: LinkType = LinkType.FINISH_TO_START
    lag_days: float = 0


class LinkCreate(BaseModel):
    """`POST /api/links`: `predecessor_id` blocks `successor_id` (it must finish before the successor starts)."""

    predecessor_id: int
    successor_id: int
    type: LinkType = LinkType.FINISH_TO_START
    lag_days: float = 0


class LinkWithDetails(BaseModel):
    """A live dependency, with whether the two tasks' dates contradict it."""

    id: int
    predecessor_id: int
    successor_id: int
    type: LinkType = LinkType.FINISH_TO_START
    lag_days: float = 0
    conflict: bool = False
    conflict_reason: str | None = Field(default=None, description="Why the dates contradict the link, if they do")


class TaskDependencyItem(BaseModel):
    """The task at the other end of one of a task's dependencies (`GET /api/tasks/{id}/links`)."""

    link_id: int
    task_id: int
    title: str
    status: Status
    start_date: date | None = None
    deadline: date | None = None
    conflict: bool = False
    conflict_reason: str | None = None


class TaskDependenciesResponse(BaseModel):
    blocked_by: list[TaskDependencyItem] = Field(default_factory=list, description="Predecessors: tasks this one waits on")
    blocks: list[TaskDependencyItem] = Field(default_factory=list, description="Successors: tasks waiting on this one")


class Capture(BaseModel):
    id: int | None = None
    text: str = Field(min_length=1)
    source: CaptureSource = CaptureSource.MOBILE
    project_code: str | None = None
    priority: Priority = Priority.NORMAL
    tags: list[str] = Field(default_factory=list)
    processed: bool = False
    created_at: datetime | None = None


class CaptureRequest(BaseModel):
    """A quick note from the Android capture screen (`POST /api/capture`)."""

    content: str = Field(min_length=1)
    # The project becomes a folder name, so only plain codes are allowed (no path separators).
    project: str = Field(default="Inbox", pattern=r"^[A-Za-z0-9_-]+$", max_length=64)
    priority: Priority = Priority.NORMAL
    source: str | None = Field(default=None, pattern=r"^[A-Za-z0-9 _-]+$", max_length=32, description='e.g. "verbal", "meeting"')
    space_id: int = Field(default=1, description="Space whose content/ receives the note")

    @field_validator("content")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("content must not be blank")
        return value

    @field_validator("priority", mode="before")
    @classmethod
    def _lowercase_priority(cls, value: object) -> object:
        """The app sends display labels ("Low", "Normal", "High")."""
        return value.lower() if isinstance(value, str) else value


class CaptureResponse(BaseModel):
    path: str = Field(description="Path of the new note relative to the notes directory")


class GanttTask(BaseModel):
    """One bar (or milestone diamond) on the desktop Gantt chart."""

    id: int
    name: str
    start_date: date | None = Field(description="None when the imported Gantt had no dates for the task")
    end_date: date | None
    completion_percent: float = Field(ge=0, le=100)
    status: Status
    is_milestone: bool
    custom_fields: dict[str, Any] = Field(default_factory=dict, description="For colouring the bar by a dropdown field")


class GanttProject(BaseModel):
    """A swimlane: one project and its Gantt tasks, sorted by start date (undated last)."""

    id: int
    code: str
    name: str
    color: str | None = Field(default=None, description="The project's colour, if set")
    tasks: list[GanttTask]


class GanttResponse(BaseModel):
    projects: list[GanttProject]


class TriageKind(str, Enum):
    GANTT_TASK = "gantt_task"
    CAPTURE = "capture"


class TriageRank(int, Enum):
    """Morning List buckets, most urgent first."""

    OVERDUE = 1
    TODAY = 2
    CAPTURE_HIGH = 3
    CAPTURE_NORMAL = 4
    UPCOMING = 5
    CAPTURE_LOW = 6


class TriageItem(BaseModel):
    """One entry on the Morning List: an active Gantt task or an unprocessed capture note."""

    id: str = Field(description='"task:<id>" or "note:<path>"')
    kind: TriageKind
    rank: TriageRank
    title: str
    project: str | None = Field(description="Project code; None for Inbox captures")
    priority: Priority
    status: Status | None = Field(default=None, description="Gantt tasks only")
    assignee: str | None = Field(default=None, description="Gantt tasks only; who has claimed the task")
    start_date: date | None = None
    due_date: date | None = None
    created: datetime | None = Field(default=None, description="Capture notes only")
    path: str | None = Field(default=None, description="Capture note path relative to the notes directory")
    note_path: str | None = Field(default=None, description="Gantt tasks only; the linked note, relative to content/")
    content: str | None = None
    tags: list[str] = Field(default_factory=list)

    @field_validator("tags", mode="before")
    @classmethod
    def _clean_tags(cls, value: Any) -> list[str]:
        return clean_tags(value)


class TimeEntry(BaseModel):
    """One time sheet row from the evening check-in."""

    # None, "Inbox" or "Overhead" log the time without a project.
    project: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]+$", max_length=32)
    hours: float = Field(gt=0, le=24)
    notes: str = ""


class CheckInRequest(BaseModel):
    """`POST /api/checkin`: tasks finished today and the day's time sheet."""

    completed_task_ids: list[int] = Field(default_factory=list)
    time_entries: list[TimeEntry] = Field(default_factory=list)
    day: date | None = Field(default=None, description="Day the hours are logged against; defaults to today")


class CheckInResponse(BaseModel):
    completed_task_ids: list[int]
    time_log_ids: list[int]
    total_hours: float


class Note(BaseModel):
    """A markdown note. Known front-matter keys are typed; unknown keys are kept as extras."""

    model_config = ConfigDict(extra="allow")

    path: str = Field(description="Path relative to the notes directory")
    title: str | None = None
    type: str | None = Field(default=None, description="e.g. wiki, meeting, decision")
    project: str | None = None
    tags: list[str] = Field(default_factory=list)
    people: list[str] = Field(default_factory=list)
    created: date | datetime | None = None
    updated: date | datetime | None = None
    content: str = ""


class Email(BaseModel):
    """An email saved as markdown into the intake drop folder."""

    path: str | None = None
    subject: str = ""
    sender: str
    to: list[str] = Field(default_factory=list)
    cc: list[str] = Field(default_factory=list)
    received_at: datetime | None = None
    project: str | None = None
    priority: Priority = Priority.NORMAL
    attachments: list[str] = Field(default_factory=list)
    body: str = ""


class ChatRole(str, Enum):
    USER = "user"
    ASSISTANT = "assistant"


class ChatAttachment(BaseModel):
    """A file attached to a chat message, uploaded to the space's assets by `POST /api/notes/image`."""

    name: str
    url: str  # /api/notes/image/<asset name>?space_id=<id>
    size: int | None = None
    content_type: str | None = None


class ChatMessage(BaseModel):
    role: ChatRole
    content: str
    attachments: list[ChatAttachment] = Field(default_factory=list)


class ChatRequest(BaseModel):
    """`POST /api/chat`: the whole conversation so far (the server keeps no chat state)."""

    messages: list[ChatMessage] = Field(min_length=1)
    access_mode: AccessMode = AccessMode.ASK_FIRST
    space_id: int = Field(default=1, description="The active space: the agent only sees its notes and tasks")
    note_path: str | None = Field(default=None, description="The note the user has open, relative to content/")
    model: str | None = Field(
        default=None,
        pattern=r"^(gemini/|models/|claude/)?[A-Za-z0-9._-]+$",
        description="The model to answer with, e.g. `claude-opus-5-5` (local Claude CLI) or `gemini-2.5-pro` "
        "(local Gemini CLI); the server's default if not given",
    )
    reasoning_effort: Literal["low", "medium", "high"] | None = Field(
        default=None, description="How hard the model thinks; the model's own default if not given"
    )
    cad_mode: bool = Field(
        default=False, description="Offer the Autodesk Vault / Inventor CAD tools (also switched on by /inventor etc.)"
    )

    @field_validator("messages")
    @classmethod
    def _ends_with_user(cls, value: list[ChatMessage]) -> list[ChatMessage]:
        last = value[-1]
        if last.role != ChatRole.USER or not (last.content.strip() or last.attachments):
            raise ValueError("the last message must be a user message with text or attachments")
        return value


class SavedPromptIn(BaseModel):
    """`POST /api/prompts` and `PUT /api/prompts/{id}`: a slash command and the instruction it sends."""

    command: str = Field(description='e.g. "/prep"; the leading slash is optional')
    space_id: int = Field(default=1, description="The space the command belongs to (kept as is by `PUT`)")
    description: str = Field(default="", max_length=200, description="One line shown in the chat's command menu")
    instruction: str = Field(min_length=1, description="What the agent is told to do when the command is used")
    whiteboard: bool = Field(default=False, description="Show this command in the whiteboard's Send to assistant dropdown")

    @field_validator("command")
    @classmethod
    def _normalise_command(cls, value: str) -> str:
        command = "/" + value.strip().lstrip("/").lower()
        if not re.fullmatch(r"/[a-z0-9][a-z0-9_-]{0,30}", command):
            raise ValueError("command must be a slash and up to 31 letters, digits, '-' or '_', e.g. /prep")
        return command

    @field_validator("description")
    @classmethod
    def _strip_description(cls, value: str) -> str:
        return value.strip()

    @field_validator("instruction")
    @classmethod
    def _instruction_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("instruction must not be blank")
        return value.strip()


class SavedPrompt(SavedPromptIn):
    id: int
    created_at: datetime | None = None


class NoteState(str, Enum):
    """A note's `state` front-matter: drafts are edited in the desktop app, published notes are read-only there.

    A note without `state` is published (notes written before Phase 9.3); new notes start as drafts.
    """

    DRAFT = "draft"
    PUBLISHED = "published"


class NoteSummary(BaseModel):
    """One entry in the desktop page tree (`GET /api/notes`)."""

    path: str = Field(description="Path relative to the notes directory")
    title: str
    state: NoteState = Field(
        default=NoteState.PUBLISHED,
        description="The note's front-matter `state`; published when missing or unreadable",
    )


class NoteReference(NoteSummary):
    """A note linked to or from another note (`GET /api/notes/references`)."""

    direction: Literal["incoming", "outgoing", "both"] = Field(
        description="`outgoing`: the note links to it; `incoming`: it links to the note; `both`: each links the other"
    )


class NoteReferencesResponse(BaseModel):
    """The notes a note links to and the notes linking to it, for the note's `References` container."""

    path: str
    linked_notes: list[NoteReference] = Field(default_factory=list)


class NotePreviewItem(BaseModel):
    """One piece of a note's card snapshot (`NoteRecent.preview`), in the note's natural document order.

    `image` items only ever carry a `/api/notes/image/...` `src` (never a local path or an external URL)."""

    kind: Literal["heading", "text", "check", "bullet", "image", "widget"]
    text: str = ""
    checked: bool = False
    src: str = ""
    alt: str = ""


class NoteRecent(NoteSummary):
    """One note in the editor's link picker (`GET /api/notes/recent`): most recently modified first."""

    tags: list[str] = Field(default_factory=list)
    modified: datetime = Field(description="When the file was last written")
    preview: list[NotePreviewItem] = Field(
        default_factory=list, description="The top of the note, in order, for the mobile cards view"
    )


class NoteFile(BaseModel):
    """`GET /api/notes/file`: a note as stored on disk."""

    path: str
    frontmatter: dict[str, Any] = Field(default_factory=dict)
    content: str


class NoteVersionSummary(BaseModel):
    """One entry of `GET /api/notes/history`: a saved version of a note, newest first."""

    id: int
    timestamp: datetime = Field(description="When the version was saved (naive UTC)")
    action: str = Field(description="create, update, rename, delete")
    source: str = Field(description="Who made the change: desktop, gemini, restore, ...")
    title: str | None = Field(default=None, description="The version's front-matter `title`")
    state: str | None = Field(default=None, description="The version's front-matter `state`")
    content_length: int = Field(description="Characters in the version's body")


class NoteVersionDetail(BaseModel):
    """`GET /api/notes/history/{id}`: a saved version of a note in full."""

    id: int
    timestamp: datetime
    action: str
    source: str
    path: str = Field(description="The note's path when this version was saved")
    frontmatter: dict[str, Any] = Field(default_factory=dict)
    content: str


class NoteUpdate(BaseModel):
    """`PUT /api/notes/file`: save a note's body and/or set its state. Other front-matter is kept."""

    space_id: int
    path: str = Field(min_length=1, description="Relative to content/")
    content: str | None = Field(default=None, description="The new body (without front-matter); unchanged if omitted")
    state: NoteState | None = Field(default=None, description="Unchanged if omitted")
    title: str | None = Field(default=None, description="The new front-matter `title`; unchanged if omitted")
    tags: list[str] | None = Field(
        default=None, description="The new front-matter `tags` (an empty list removes them); unchanged if omitted"
    )

    @field_validator("tags")
    @classmethod
    def _clean_tags(cls, value: list[str] | None) -> list[str] | None:
        return None if value is None else clean_tags(value)

    @field_validator("title")
    @classmethod
    def _title_not_blank(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("title must not be blank")
        return None if value is None else value.strip()


class ImageUpload(BaseModel):
    """`POST /api/notes/image`: where a pasted image is served from, for the note's markdown."""

    url: str


class NewSpreadsheetRequest(BaseModel):
    """`POST /api/notes/spreadsheet/new`: a blank workbook attached to the space, named `title` (`.xlsx` added)."""

    space_id: int
    title: str = Field(default="Spreadsheet.xlsx", max_length=200)


class NewSpreadsheet(BaseModel):
    """The blank workbook made: the URL it's served from, its stored name, and the file name to link it under."""

    url: str
    name: str
    title: str


class AssetWritten(BaseModel):
    """`PUT /api/notes/image/{name}`: the asset replaced, and its new size in bytes."""

    status: str = "ok"
    name: str
    size: int


class AssetOpened(BaseModel):
    """`POST /api/notes/image/{name}/open`: the asset opened with its default program, and where it is on disk."""

    status: str = "ok"
    path: str


class MarkupComment(BaseModel):
    """A sticky-note comment pinned to a point on an image or a PDF's page (counted from 0), in its pixels."""

    id: str = Field(max_length=64)
    x: float
    y: float
    text: str = Field(max_length=10_000)
    isExpanded: bool = False
    page: int = Field(default=0, ge=0)


class MediaMarkup(BaseModel):
    """`GET`/`PUT /api/notes/image/{name}/markup`: the strokes and comments drawn over a stored image or PDF, kept in a
    sidecar beside it. Strokes are the lightbox's own (see MediaLightbox.tsx), each with the PDF page it's on, and stored as
    they come."""

    strokes: list[dict[str, Any]] = Field(default_factory=list, max_length=10_000)
    comments: list[MarkupComment] = Field(default_factory=list, max_length=1_000)


class ProposedEdit(BaseModel):
    """A note write the agent wanted to make in `ask_first` mode, waiting for the user's approval."""

    path: str = Field(description="Path relative to the notes directory")
    content: str
    frontmatter: dict[str, Any] = Field(default_factory=dict)
    previous_content: str | None = Field(description="Current content on disk; None for a new note")
    previous_frontmatter: dict[str, Any] | None = None
    base_hash: str | None = Field(
        description="SHA-256 of the note file when the edit was proposed; None for a new note"
    )


class ToolCallSummary(BaseModel):
    """One tool call the agent made while answering, for display in the chat."""

    name: str
    arguments: dict[str, Any]
    ok: bool


class VaultCheckinFileItem(BaseModel):
    """One file of a proposed Vault check-in."""

    path: str = Field(description="Absolute local path of the file")
    vault_path: str | None = Field(default=None, description="`$/...` path in Vault, when known")
    file_hash: str = Field(description="SHA-256 of the file when the check-in was proposed")
    kind: str = Field(default="other", description="part, derived_part, assembly, drawing or other")
    is_new: bool = Field(default=False, description="Not in Vault yet: checked in as a new file")
    current_version: int | None = None
    checked_out_to_me: bool | None = None
    child_vault_paths: list[str] = Field(default_factory=list, description="Vault paths of the CAD files it uses")


class ProposedVaultCheckin(BaseModel):
    """A Vault check-in the agent proposed; only the user's click on the approval card carries it out."""

    files: list[VaultCheckinFileItem] = Field(default_factory=list, description="Bottom-up check-in order")
    comment: str = ""
    keep_checked_out: bool = False
    dirty_documents: list[str] = Field(default_factory=list, description="Open Inventor documents with unsaved edits")
    warnings: list[str] = Field(default_factory=list)


class ApplyVaultCheckinRequest(BaseModel):
    """`POST /api/cad/apply-checkin`: carry out a `ProposedVaultCheckin` the user approved."""

    files: list[VaultCheckinFileItem] = Field(min_length=1)
    comment: str = ""
    keep_checked_out: bool = False
    space_id: int = 1


class ApplyVaultCheckinResponse(BaseModel):
    ok: bool
    results: list[dict[str, Any]] = Field(default_factory=list)
    error: str | None = None


DEFAULT_CAD_RULES_NOTE_PATH = "CAD Rules/Autodesk Inventor CAD Rules.md"


def _blank_to_none(value: Any) -> Any:
    if isinstance(value, str):
        return value.strip() or None
    return value


class InventorVaultMcpSettings(BaseModel):
    """A space's `Autodesk Inventor & Vault link` (MCP servers): which folder the CAD tools work in, and the note
    holding its CAD rules."""

    enabled: bool = Field(default=True, description="Offer the CAD tools in this space's chats")
    use_vault: bool = Field(
        default=True,
        description="True: work in `vault_folder` through Autodesk Vault. False: Inventor working folder mode, which "
        "reads the CAD files in `inventor_working_folder` directly and never calls Vault",
    )
    vault_folder: str | None = Field(default=None, description="Local Vault working folder (use_vault mode)")
    inventor_working_folder: str | None = Field(default=None, description="Folder of CAD files (no-Vault mode)")
    rules_note_path: str = Field(
        default=DEFAULT_CAD_RULES_NOTE_PATH, description="The note (any note of the space) holding the CAD rules"
    )

    @field_validator("vault_folder", "inventor_working_folder", mode="before")
    @classmethod
    def _clean_folder(cls, value: Any) -> Any:
        return _blank_to_none(value)

    @field_validator("rules_note_path", mode="before")
    @classmethod
    def _clean_rules_note(cls, value: Any) -> Any:
        value = _blank_to_none(value)
        return DEFAULT_CAD_RULES_NOTE_PATH if value is None else value.replace("\\", "/").strip("/")


class SpaceMcpSettings(BaseModel):
    """A space's MCP server integrations; other keys are kept for connectors added later."""

    model_config = ConfigDict(extra="allow")

    inventor_vault: InventorVaultMcpSettings = Field(default_factory=InventorVaultMcpSettings)


def clean_mcp_settings(value: Any) -> SpaceMcpSettings:
    """A space's stored `mcp_settings` as `SpaceMcpSettings`; anything missing or invalid means the defaults."""
    if isinstance(value, SpaceMcpSettings):
        return value
    try:
        return SpaceMcpSettings.model_validate(value or {})
    except ValueError:
        return SpaceMcpSettings()


class PickFolderRequest(BaseModel):
    """`POST /api/local-files/pick-folder`: show the native folder dialog on this machine."""

    initial_path: str | None = Field(default=None, description="Folder the dialog starts in")
    title: str | None = Field(default=None, description="Dialog description")


class PickFolderResponse(BaseModel):
    path: str | None = Field(default=None, description="The chosen folder; None if the dialog was cancelled")


class EnsureCadRulesNoteRequest(BaseModel):
    """`POST /api/cad/ensure-rules-note`: create the default CAD rules note when it is missing and link it."""

    space_id: int = 1


class EnsureCadRulesNoteResponse(BaseModel):
    path: str = Field(description="The CAD rules note, relative to the space's content/")
    created: bool = Field(description="False if the note already existed")
    mcp_settings: SpaceMcpSettings


class CadStatusResponse(BaseModel):
    """`GET /api/cad/status`: whether Inventor and Vault can be reached, and how the space's link is set up."""

    inventor: dict[str, Any] = Field(default_factory=dict)
    vault: dict[str, Any] = Field(default_factory=dict)
    bridge_built: bool = False
    addin_installed: bool = False
    settings: InventorVaultMcpSettings = Field(default_factory=InventorVaultMcpSettings)
    working_folder: str | None = Field(default=None, description="The folder the CAD tools work in, if set")
    working_folder_exists: bool = False
    rules_note_exists: bool = False


class ChatResponse(BaseModel):
    reply: str
    proposed_edits: list[ProposedEdit] = Field(default_factory=list)
    written_paths: list[str] = Field(default_factory=list, description="Notes written (write_directly mode)")
    tool_calls: list[ToolCallSummary] = Field(default_factory=list)
    proposed_checkins: list[ProposedVaultCheckin] = Field(default_factory=list)

    @model_serializer(mode="wrap")
    def _omit_empty_checkins(self, handler: Any) -> dict[str, Any]:
        """Leave `proposed_checkins` out when empty, so responses without CAD mode look exactly as before."""
        data = handler(self)
        if isinstance(data, dict) and not data.get("proposed_checkins"):
            data.pop("proposed_checkins", None)
        return data


class ApplyEditRequest(BaseModel):
    """`POST /api/notes/apply-edit`: commit a `ProposedEdit` the user approved."""

    space_id: int = 1
    path: str
    content: str
    frontmatter: dict[str, Any] = Field(default_factory=dict)
    base_hash: str | None = None


class ApplyEditResponse(BaseModel):
    path: str
    written: bool = Field(description="False if the note already had exactly this text")


# --- Spaces, content tree and the task engine (Phase 9) ------------------------


class NoteRoot(str, Enum):
    """The two folders of a space: the notes and the note templates."""

    CONTENT = "content"
    TEMPLATES = "templates"


class SpaceIn(BaseModel):
    """`POST /api/spaces`."""

    name: str = Field(min_length=1, max_length=64)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("name must not be blank")
        return value.strip()


class CustomFieldType(str, Enum):
    TEXT = "text"
    NUMBER = "number"
    DATE = "date"
    CHECKBOX = "checkbox"
    # One of the field's `options`.
    DROPDOWN = "dropdown"
    # A person's name, picked from the space's People directory.
    PERSON = "person"


class CustomFieldDef(BaseModel):
    """One custom task field of a space (`Space.custom_fields_schema`); tasks keep its value under `id`."""

    id: str = Field(pattern=r"^[a-z0-9_-]{1,64}$", description="Stable key in `Task.custom_fields`")
    name: str = Field(min_length=1, max_length=64)
    type: CustomFieldType = CustomFieldType.TEXT
    options: list[str] = Field(
        default_factory=list, max_length=100, description="The choices of a dropdown field, in order; [] for other types"
    )
    colors: dict[str, str] = Field(
        default_factory=dict,
        description='Dropdown option -> its "#rrggbb" colour, for pills and Gantt bars; options left out have none',
    )
    show_inline: bool = Field(default=False, description="Show this field in the inline task creation card")

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("name must not be blank")
        return value.strip()

    @field_validator("options")
    @classmethod
    def _clean_options(cls, value: list[str]) -> list[str]:
        options = list(dict.fromkeys(o.strip() for o in value if o.strip()))
        if any(len(o) > 128 for o in options):
            raise ValueError("options must be at most 128 characters")
        return options

    @field_validator("colors", mode="before")
    @classmethod
    def _clean_colors(cls, value: Any) -> dict[str, str]:
        if not value:
            return {}
        if not isinstance(value, dict):
            raise ValueError("colors must map options to hex codes")
        colors = {}
        for option, color in value.items():
            color = clean_color(color)
            if isinstance(option, str) and option.strip() and color is not None:
                colors[option.strip()] = color
        return colors

    @model_validator(mode="after")
    def _options_for_dropdowns(self) -> "CustomFieldDef":
        if self.type is not CustomFieldType.DROPDOWN:
            self.options = []
        elif not self.options:
            raise ValueError("a dropdown field needs at least one option")
        # A colour only applies to an option the field still has.
        self.colors = {option: color for option, color in self.colors.items() if option in self.options}
        return self


# Status -> the statuses a task may move to next -> whether that move asks for a comment.
StatusFlow = dict[Status, dict[Status, bool]]


def clean_status_flow(value: Any) -> StatusFlow | None:
    """A stored status flow that parses; None or {} means every transition is allowed without a comment.

    Flows from before the comment flag hold a list of targets per status: those moves don't ask for a comment.
    """
    if not isinstance(value, dict):
        return None
    flow: StatusFlow = {}
    for source, targets in value.items():
        try:
            if isinstance(targets, list):
                targets = dict.fromkeys(targets, False)
            flow[Status(source)] = {Status(t): bool(comment) for t, comment in (targets or {}).items()}
        except (AttributeError, TypeError, ValueError):
            continue
    return flow or None


def clean_status_colors(value: Any) -> dict[Status, str]:
    """Stored status colours that parse: unknown statuses and bad colours are dropped; None means none."""
    if not isinstance(value, dict):
        return {}
    colors: dict[Status, str] = {}
    for status, color in value.items():
        try:
            color = clean_color(color)
            if color is not None:
                colors[Status(status)] = color
        except ValueError:
            continue
    return colors


def clean_rag_folders(value: Any) -> list[str]:
    """RAG folder paths stripped, without blanks or repeats; anything but a list (e.g. None) means none."""
    if not isinstance(value, list):
        return []
    return list(dict.fromkeys(path.strip() for path in value if isinstance(path, str) and path.strip()))


def clean_custom_fields_schema(value: Any) -> list[CustomFieldDef]:
    """Stored custom field definitions that parse; None means none."""
    fields = []
    for raw in value or []:
        try:
            fields.append(CustomFieldDef.model_validate(raw))
        except ValueError:
            continue
    return fields


DEFAULT_QUICK_NOTE_FOLDER = "Inbox"
DEFAULT_MEETING_NOTES_FOLDER = "Meetings"

_ILLEGAL_FOLDER_CHARS = re.compile(r'[<>:"|?*\x00-\x1f]')


def _clean_default_folder(value: Any) -> Any:
    """A default note folder relative to content/: `/` separators, no outer slashes; `""` is content/ itself.

    Rejects `..`, `.` and hidden (`.`-prefixed) segments and characters Windows cannot hold in a path.
    """
    if value is None or not isinstance(value, str):
        return value
    value = value.replace("\\", "/").strip().strip("/")
    if not value:
        return ""
    if _ILLEGAL_FOLDER_CHARS.search(value):
        raise ValueError('a folder cannot contain < > : " | ? * or control characters')
    segments = [segment.strip() for segment in value.split("/")]
    if any(not segment for segment in segments):
        raise ValueError("a folder cannot have empty segments")
    if any(segment.startswith(".") for segment in segments):
        raise ValueError("a folder cannot contain '.', '..' or hidden (dot) segments")
    return "/".join(segments)


class SpaceDefaultFolders(BaseModel):
    """Where a space's new quick notes and meeting minutes go, relative to content/ (`""` = content/ itself).

    Folders that do not exist yet are made on the first note written into them.
    """

    quick_notes: str = Field(default=DEFAULT_QUICK_NOTE_FOLDER, max_length=200)
    meeting_notes: str = Field(default=DEFAULT_MEETING_NOTES_FOLDER, max_length=200)

    @field_validator("quick_notes", "meeting_notes", mode="before")
    @classmethod
    def _clean(cls, value: Any, info: Any) -> Any:
        if value is None:
            return cls.model_fields[info.field_name].default
        return _clean_default_folder(value)


def clean_default_folders(value: Any) -> SpaceDefaultFolders:
    """A space's stored `default_folders` as `SpaceDefaultFolders`; anything missing or invalid means the defaults."""
    if isinstance(value, SpaceDefaultFolders):
        return value
    if not isinstance(value, dict):
        return SpaceDefaultFolders()
    folders = {}
    for key in ("quick_notes", "meeting_notes"):
        try:
            folders[key] = SpaceDefaultFolders.model_validate({key: value.get(key)}).model_dump()[key]
        except ValueError:
            continue
    return SpaceDefaultFolders(**folders)


class SpaceUpdate(BaseModel):
    """`PUT /api/spaces/{id}`: rename a space and/or set its task preferences. Unsent fields are kept."""

    name: str | None = Field(default=None, min_length=1, max_length=64)
    status_flow: StatusFlow | None = Field(
        default=None,
        description="Status -> the statuses a task may move to next -> whether that move asks for a comment; "
        "a status left out (or a null/empty flow) may move anywhere without a comment",
    )
    custom_fields_schema: list[CustomFieldDef] | None = Field(
        default=None,
        description="Replaces the space's custom fields. Tasks lose the values of fields left out, and of fields whose "
        "type changed that don't fit the new type; other values are kept",
    )
    renamed_options: dict[str, dict[str, str]] = Field(
        default_factory=dict,
        description="Field id -> old dropdown option -> its new name: tasks holding the old option are moved to the new "
        "one. Only used together with `custom_fields_schema`",
    )
    status_colors: dict[Status, str] | None = Field(
        default=None,
        description="Replaces the space's status colours: status -> its \"#rrggbb\" colour for task pills; "
        "statuses left out (or a null/empty map) use the app's defaults",
    )
    rag_folders: list[str] | None = Field(
        default=None,
        description="Replaces the local folders (absolute paths or network shares) the Co-pilot agent searches",
    )
    mcp_settings: SpaceMcpSettings | None = Field(
        default=None, description="Replaces the space's MCP server settings (e.g. the Autodesk Inventor & Vault link)"
    )
    default_folders: SpaceDefaultFolders | None = Field(
        default=None, description="Replaces the folders new quick notes and meeting minutes go into"
    )

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str | None) -> str:
        if value is None or not value.strip():
            raise ValueError("name must not be blank")
        return value.strip()

    @field_validator("renamed_options")
    @classmethod
    def _strip_renames(cls, value: dict[str, dict[str, str]]) -> dict[str, dict[str, str]]:
        return {
            field_id: {old.strip(): new.strip() for old, new in renames.items() if old.strip() and new.strip()}
            for field_id, renames in value.items()
        }

    @field_validator("rag_folders")
    @classmethod
    def _clean_rag_folders(cls, value: list[str] | None) -> list[str] | None:
        return None if value is None else clean_rag_folders(value)

    @field_validator("status_flow")
    @classmethod
    def _empty_is_none(cls, value: StatusFlow | None) -> StatusFlow | None:
        return value or None

    @field_validator("status_colors", mode="before")
    @classmethod
    def _clean_status_colors(cls, value: Any) -> dict[Any, str] | None:
        if value is None:
            return None
        if not isinstance(value, dict):
            raise ValueError("status_colors must map statuses to hex codes")
        colors = {status: clean_color(color) for status, color in value.items()}
        return {status: color for status, color in colors.items() if color is not None}

    @field_validator("custom_fields_schema")
    @classmethod
    def _unique_ids(cls, value: list[CustomFieldDef] | None) -> list[CustomFieldDef]:
        value = value or []
        ids = [field.id for field in value]
        if len(ids) != len(set(ids)):
            raise ValueError("custom field ids must be unique")
        return value


class Space(SpaceIn):
    id: int
    status_flow: StatusFlow | None = Field(default=None, description="See `SpaceUpdate.status_flow`")
    custom_fields_schema: list[CustomFieldDef] = Field(default_factory=list)
    status_colors: dict[Status, str] = Field(default_factory=dict, description="See `SpaceUpdate.status_colors`")
    rag_folders: list[str] = Field(default_factory=list, description="See `SpaceUpdate.rag_folders`")
    mcp_settings: SpaceMcpSettings = Field(default_factory=SpaceMcpSettings, description="See `SpaceUpdate.mcp_settings`")
    default_folders: SpaceDefaultFolders = Field(
        default_factory=SpaceDefaultFolders, description="See `SpaceUpdate.default_folders`"
    )
    created_at: datetime | None = None

    @field_validator("mcp_settings", mode="before")
    @classmethod
    def _clean_mcp(cls, value: Any) -> SpaceMcpSettings:
        return clean_mcp_settings(value)

    @field_validator("default_folders", mode="before")
    @classmethod
    def _clean_default_folders(cls, value: Any) -> SpaceDefaultFolders:
        return clean_default_folders(value)

    @field_validator("status_flow", mode="before")
    @classmethod
    def _clean_flow(cls, value: Any) -> StatusFlow | None:
        return clean_status_flow(value)

    @field_validator("custom_fields_schema", mode="before")
    @classmethod
    def _clean_fields(cls, value: Any) -> list[CustomFieldDef]:
        return clean_custom_fields_schema(value)

    @field_validator("status_colors", mode="before")
    @classmethod
    def _clean_colors(cls, value: Any) -> dict[Status, str]:
        return clean_status_colors(value)

    @field_validator("rag_folders", mode="before")
    @classmethod
    def _clean_folders(cls, value: Any) -> list[str]:
        return clean_rag_folders(value)


class FolderNode(BaseModel):
    """A folder in a space's `content/` tree with its sub-folders and notes (`GET /api/tree`)."""

    name: str
    path: str = Field(description="Relative to content/; empty for the root")
    is_project: bool = False
    is_reference: bool = False
    project_id: int | None = Field(default=None, description="The linked Project (its tasks) when is_project")
    folders: list["FolderNode"] = Field(default_factory=list)
    notes: list[NoteSummary] = Field(default_factory=list)


class TreeResponse(BaseModel):
    space_id: int
    content: FolderNode
    templates: list[NoteSummary] = Field(default_factory=list)


class FolderMetaUpdate(BaseModel):
    """`PUT /api/folders/meta`: mark a folder as a Project and/or Reference Data. Unsent flags are kept."""

    space_id: int
    path: str = Field(min_length=1)
    is_project: bool | None = None
    is_reference: bool | None = None


class FolderMetaOut(BaseModel):
    space_id: int
    path: str
    is_project: bool
    is_reference: bool
    project_id: int | None = None


class FolderOrderUpdate(BaseModel):
    """`PUT /api/folders/order`: the custom order of a folder's notes and sub-folders, by name."""

    space_id: int
    path: str = Field(default="", description="Relative to content/; empty for the root")
    order: list[str]


class FolderCreate(BaseModel):
    """`POST /api/folders`: create an (empty) folder under content/."""

    space_id: int
    path: str = Field(min_length=1)


class NoteCreate(BaseModel):
    """`POST /api/notes`: a new note in content/, optionally scaffolded from a template."""

    space_id: int
    path: str = Field(min_length=1, description="Relative to content/; `.md` is added if missing")
    template: str | None = Field(default=None, description="Template path relative to templates/")
    title: str | None = Field(default=None, max_length=200)
    type: Literal["whiteboard"] | None = Field(
        default=None,
        description="`whiteboard` for a whiteboard page: `type: whiteboard` front-matter and an empty board's JSON as its "
        "body (see WhiteboardView.tsx); a template is ignored",
    )
    content: str | None = Field(
        default=None,
        max_length=200_000,
        description="The note's body when it has neither a template nor a type (e.g. a quick note written offline)",
    )
    tags: list[str] | None = Field(default=None, description="Tags for its front-matter")
    unique: bool = Field(
        default=False,
        description="When the path is taken, save as `<name>_2`, `<name>_3`, ... instead of answering 409",
    )

    @field_validator("tags", mode="before")
    @classmethod
    def _clean_tags(cls, value: Any) -> list[str] | None:
        return None if value is None else clean_tags(value)


class ContentKind(str, Enum):
    NOTE = "note"
    FOLDER = "folder"


class ContentMove(BaseModel):
    """`POST /api/content/move`: move a note or folder into another folder, keeping its name."""

    space_id: int
    path: str = Field(min_length=1, description="The note or folder, relative to content/")
    destination: str = Field(default="", description="The folder to move it into; empty for content/ itself")


class ContentRename(BaseModel):
    """`POST /api/content/rename`: rename a note or folder in place."""

    space_id: int
    path: str = Field(min_length=1)
    name: str = Field(min_length=1, max_length=200, description="The new name; a note keeps its `.md`")

    @field_validator("name")
    @classmethod
    def _check_name(cls, value: str) -> str:
        value = value.strip()
        if not value or value.startswith(".") or re.search(r"[\\/]", value):
            raise ValueError("a name cannot be empty, start with a dot or contain / or \\")
        return value


class ContentRef(BaseModel):
    """`POST /api/content/duplicate`: a note or folder of a space."""

    space_id: int
    path: str = Field(min_length=1)


class ContentEntry(BaseModel):
    """A note or folder after a move, rename or duplicate."""

    kind: ContentKind
    path: str = Field(description="Relative to content/")


class ProjectOption(BaseModel):
    """A project available in a space, for task filters and pickers (`GET /api/projects`)."""

    id: int
    code: str
    name: str
    color: str | None = Field(default=None, description='"#rrggbb", if set')
    folder_path: str | None = Field(default=None, description="The project folder in this space, if any")


class TaskCreate(BaseModel):
    """`POST /api/tasks`: a task in the database-backed task engine."""

    space_id: int
    project_id: int | None = None
    title: str = Field(min_length=1, max_length=500)
    description: str = ""
    status: Status = Status.BACKLOG
    priority: Priority = Priority.NORMAL
    start_date: date | None = None
    deadline: date | None = Field(default=None, description="Due date")
    assignee: str | None = Field(default=None, max_length=ASSIGNEE_MAX_LENGTH)
    assignees: list[str] = Field(default_factory=list, description="Everyone on the task; overrides `assignee` when sent")
    tags: list[str] = Field(default_factory=list)
    note_path: str | None = Field(default=None, description="The note to link, relative to content/")
    custom_fields: dict[str, Any] = Field(default_factory=dict, description="Custom field id -> value")

    @field_validator("title")
    @classmethod
    def _title_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("title must not be blank")
        return value.strip()

    @field_validator("assignee")
    @classmethod
    def _blank_is_unassigned(cls, value: str | None) -> str | None:
        return (value.strip() or None) if value is not None else None

    @field_validator("assignees", mode="before")
    @classmethod
    def _clean_assignees(cls, value: Any) -> list[str]:
        return clean_assignees(value)

    @field_validator("tags")
    @classmethod
    def _clean_tags(cls, value: list[str]) -> list[str]:
        return clean_tags(value)

    @model_validator(mode="after")
    def _sync_assignees(self) -> "TaskCreate":
        sync_sent_assignees(self)
        return self


class TaskItem(BaseModel):
    """A task as shown on the Kanban, Backlog and Gantt views (`GET /api/tasks`)."""

    id: int
    space_id: int
    project_id: int | None
    project_code: str | None
    project_color: str | None = Field(default=None, description="The project's colour, if set")
    title: str
    description: str
    status: Status
    priority: Priority
    assignee: str | None = Field(description="The first of `assignees`; kept for older clients")
    assignees: list[str] = Field(default_factory=list, description="Everyone working on the task, in order")
    start_date: date | None
    deadline: date | None
    completion_percent: float
    is_gantt_task: bool
    is_milestone: bool
    tags: list[str] = Field(default_factory=list)
    note_path: str | None = None
    comments: list[TaskComment] = Field(default_factory=list, description="Oldest first")
    custom_fields: dict[str, Any] = Field(default_factory=dict, description="Custom field id -> value")


class TaskBulkUpdate(BaseModel):
    """`POST /api/tasks/bulk-update`: apply the same change to several tasks at once (all or nothing)."""

    task_ids: list[int] = Field(min_length=1, max_length=1000)
    updates: TaskUpdate

    @field_validator("task_ids")
    @classmethod
    def _dedupe(cls, value: list[int]) -> list[int]:
        return list(dict.fromkeys(value))


class ViewType(str, Enum):
    KANBAN = "kanban"
    BACKLOG = "backlog"
    GANTT = "gantt"
    LIST = "list"


class TaskViewFilters(BaseModel):
    """The filters a saved task view applies to `GET /api/tasks`."""

    LIST_FILTERS: ClassVar[tuple[str, ...]] = ("project_id", "assignee", "priority", "status")

    project_id: list[int] | None = Field(default=None, description="Tasks of any of these projects; None means every project")
    assignee: list[str] | None = Field(
        default=None, description='Tasks assigned to any of these people; None means everyone; "" means unassigned'
    )
    tag: str | None = Field(default=None, max_length=64, description="None means any tag")
    custom_fields: dict[str, str] = Field(
        default_factory=dict,
        description='Custom field id -> the value to match (see `main._custom_field_matches`); "" matches tasks without a value',
    )
    has_deadline: bool | None = Field(default=None, description="True: only tasks with a due date; False: only without")
    has_start_date: bool | None = Field(default=None, description="True: only tasks with a start date; False: only without")
    due_after: date | None = Field(default=None, description="Only tasks due on or after this day")
    due_before: date | None = Field(default=None, description="Only tasks due on or before this day")
    priority: list[Priority] | None = Field(default=None, description="Tasks of any of these priorities; None means any")
    status: list[Status] | None = Field(
        default=None, description="Tasks in any of these statuses; None means any status but archived"
    )
    is_gantt_task: bool | None = Field(default=None, description="True: only shop floor Gantt tasks; False: only the others")
    is_milestone: bool | None = Field(default=None, description="True: only milestones; False: only the others")
    has_note: bool | None = Field(default=None, description="True: only tasks linked to a note; False: only unlinked")
    start_after: date | None = Field(default=None, description="Only tasks starting on or after this day")
    start_before: date | None = Field(default=None, description="Only tasks starting on or before this day")
    gantt_color_by: str | None = Field(
        default=None, max_length=64, description='What the Gantt bars are coloured by: a dropdown field id, or None/"project"'
    )

    @model_validator(mode="before")
    @classmethod
    def _single_values_as_lists(cls, data: Any) -> Any:
        """Views saved before the multi-select filters hold one value (or null) per list filter."""
        if not isinstance(data, dict):
            return data
        data = dict(data)
        for key in cls.LIST_FILTERS:
            value = data.get(key)
            if value is not None and not isinstance(value, list):
                data[key] = [value]
        return data

    @field_validator(*LIST_FILTERS)
    @classmethod
    def _empty_is_any(cls, value: list | None) -> list | None:
        """Duplicates are dropped; an empty list means "any", like None."""
        return (list(dict.fromkeys(value)) or None) if value is not None else None

    @field_validator("custom_fields", mode="before")
    @classmethod
    def _values_as_text(cls, value: Any) -> dict[str, str]:
        """Filter values as the text sent in `GET /api/tasks?cf=<id>:<value>`; null values are dropped."""
        if not isinstance(value, dict):
            return {}
        texts = {}
        for key, item in value.items():
            if item is None or not isinstance(key, str):
                continue
            texts[key] = ("true" if item else "false") if isinstance(item, bool) else str(item).strip()
        return texts

    @field_validator("assignee", mode="before")
    @classmethod
    def _strip_assignee(cls, value: Any) -> Any:
        if isinstance(value, list):
            return [item.strip() if isinstance(item, str) else item for item in value]
        return value

    @field_validator("tag")
    @classmethod
    def _blank_is_any_tag(cls, value: str | None) -> str | None:
        return (value.strip() or None) if value is not None else None


class TaskViewIn(BaseModel):
    """`POST /api/views`: a named Kanban, Backlog, Gantt or List view of a space's tasks."""

    space_id: int
    name: str = Field(min_length=1, max_length=64)
    view_type: ViewType
    filters: TaskViewFilters = Field(default_factory=TaskViewFilters)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("name must not be blank")
        return value.strip()


class TaskViewUpdate(BaseModel):
    """`PUT /api/views/{id}`: rename a view and/or replace its filters. Unsent fields are kept."""

    name: str | None = Field(default=None, min_length=1, max_length=64)
    filters: TaskViewFilters | None = None

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("name must not be blank")
        return value.strip() if value is not None else None


class TaskView(TaskViewIn):
    id: int
    created_at: datetime | None = None


# --- People -----------------------------------------------------------------------


class PersonIn(BaseModel):
    """`POST /api/people` and `PUT /api/people/{id}`: a contact in a space's People directory."""

    space_id: int
    # At most a task's `assignee`, so anyone in the directory can be assigned a task.
    name: str = Field(min_length=1, max_length=64)
    email: str | None = Field(default=None, max_length=254)
    company: str | None = Field(default=None, max_length=128)
    is_external: bool = Field(default=False, description="Outside the organisation, e.g. a client or supplier")
    avatar_url: str | None = Field(default=None, max_length=2048, description="None shows the person's initials")
    is_me: bool = Field(default=False, description="The app's user; marking someone unmarks the rest of the space")
    color: str | None = Field(default=None, description='"#rrggbb" for their avatar medallion; None uses the default')

    @field_validator("color", mode="before")
    @classmethod
    def _clean_color(cls, value: Any) -> str | None:
        return clean_color(value)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("name must not be blank")
        return value.strip()

    @field_validator("email", "company", "avatar_url")
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        return (value.strip() or None) if value is not None else None

    @field_validator("email")
    @classmethod
    def _looks_like_email(cls, value: str | None) -> str | None:
        if value is not None and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
            raise ValueError("email must look like name@example.com")
        return value

    @field_validator("avatar_url")
    @classmethod
    def _http_url(cls, value: str | None) -> str | None:
        if value is not None and not re.match(r"https?://", value, re.IGNORECASE):
            raise ValueError("avatar_url must start with http:// or https://")
        return value


class Person(PersonIn):
    id: int
    name: str  # people saved before the 64-character limit keep their longer names
    created_at: datetime | None = None


class UrlMetadata(BaseModel):
    """A web page's metadata for a link pill: its title (from the page, or else from its URL), or None for a non-web URL."""

    title: str | None = None


class LocalPathRequest(BaseModel):
    """`POST /api/local-files/open`: a local file or folder linked from a note (path or `file://` URL)."""

    path: str = Field(min_length=1)


class LocalFileStat(BaseModel):
    """`GET /api/local-files/stat`: a local file or folder, for a remote client to confirm its download."""

    name: str
    type: Literal["file", "directory"]
    size: int
    partial: bool = False  # a folder too big to measure in full: `size` counts only its first files
    unc_path: str | None = None  # the path on the network share, a mapped drive's resolved (see local_files.to_unc_path)


class LocalFileCheck(BaseModel):
    """`GET /api/local-files/check`: whether a linked path exists on this machine, checked as a link is typed."""

    exists: bool
    name: str | None = None
    type: Literal["file", "directory", "unknown"] | None = None
    path: str
    unc_path: str | None = None
    error: str | None = None


class ChatHistoryPayload(BaseModel):
    """`PUT /api/chat/history`: client chat threads and active thread for a space."""

    space_id: int
    threads: list[dict[str, Any]] = Field(default_factory=list)
    active_id: str | None = None


class ChatThreadLinksUpdate(BaseModel):
    """`PATCH /api/chat/history/{thread_id}/links`: replace a conversation's linked notes."""

    space_id: int
    linked_notes: list[str] = Field(default_factory=list)


class ChatHistoryResponse(BaseModel):
    """`GET /api/chat/history` and `PUT /api/chat/history`: saved chat threads and active thread for a space."""

    space_id: int
    threads: list[dict[str, Any]] = Field(default_factory=list)
    active_id: str | None = None


# --- Voice notes (see voice.py) ---------------------------------------------------------------------------------

VoiceSource = Literal["mic", "loopback", "mixed"]
# A listen widget's id, as the desktop makes them (`lw_` and random letters): it names the block in its note.
_WIDGET_ID = r"^[A-Za-z0-9_-]{1,64}$"


class AudioDevice(BaseModel):
    index: int
    name: str
    host_api: str = ""
    channels: int
    default_samplerate: int


class AudioDevices(BaseModel):
    """`GET /api/voice/devices`: what a recording can capture, microphones and system audio (loopback)."""

    mics: list[AudioDevice]
    loopbacks: list[AudioDevice]
    default_mic_index: int | None = None
    default_loopback_index: int | None = None


class VoiceStartRequest(BaseModel):
    """`POST /api/voice/recording/start`: what to record, and the listen widget (in its note) that records it."""

    source: VoiceSource = "mic"
    # The devices (`GET /api/voice/devices` indexes) to record from; the defaults when not given.
    mic_device_index: int | None = Field(default=None, validation_alias=AliasChoices("mic_device_index", "mic_index"))
    loopback_device_index: int | None = Field(
        default=None, validation_alias=AliasChoices("loopback_device_index", "loopback_index")
    )
    widget_id: str = Field(pattern=_WIDGET_ID)
    space_id: int = 1
    note_path: str | None = None


class VoiceStatus(BaseModel):
    """`GET /api/voice/recording/status`: the app's one recording, if any, and the widget that owns it."""

    is_recording: bool
    is_paused: bool = False
    # Stopped and being transcribed; no new recording can start till it's done.
    is_processing: bool = False
    stage: str | None = None
    elapsed_seconds: float = 0.0
    source: str | None = None
    started_at: str | None = None
    widget_id: str | None = None
    space_id: int | None = None
    note_path: str | None = None


class VoiceParticipant(BaseModel):
    speaker_id: str  # `Participant 2`: the speaker's cluster, as the dialogue first named them
    display_name: str
    is_tagged: bool = False
    email: str = ""
    cluster_id: int | None = None
    audio_stem: str | None = None
    snippet_url: str | None = None
    sample_text: str = ""


class VoiceResult(BaseModel):
    """A transcribed recording: what a completed listen widget holds (and its ```listen block in the note)."""

    model_config = ConfigDict(extra="allow")

    id: str
    status: Literal["completed"] = "completed"
    source: str
    recorded_at: str | None = None
    duration: float
    audio_file: str
    audio_url: str
    participants: list[VoiceParticipant] = Field(default_factory=list)
    dialogue: str = ""
    full_text: str = ""
    # Whether the result was written into the widget's block in its note on disk.
    note_updated: bool = False
    # The note it was written into (`POST /api/voice/transcribe` makes one when it isn't given one).
    note_path: str | None = None
    # The note's new title when `POST /api/voice/transcribe` was asked to name it after the meeting's topic.
    note_title: str | None = None


class VoiceLiveSegment(BaseModel):
    """One line of a live (progressive) transcript: seconds from the start of the recording, unattributed."""

    start: float
    end: float
    text: str


class VoiceChunkResult(BaseModel):
    """`POST /api/voice/transcribe-chunk`: a few seconds of a recording in progress, transcribed. Nothing is saved."""

    segments: list[VoiceLiveSegment] = Field(default_factory=list)
    text: str = ""


class VoiceTagRequest(BaseModel):
    """`POST /api/voice/tag-participant`: name a speaker of a recording, enrolling their voiceprint."""

    speaker_id: str = Field(min_length=1, max_length=64)
    alias: str = Field(min_length=1, max_length=120)
    email: str | None = Field(default=None, max_length=200)
    audio_stem: str | None = Field(default=None, max_length=120)
    cluster_id: int | None = None
    # The widget's data as the page has it, returned tagged.
    block: dict[str, Any] = Field(default_factory=dict)
    # The widget's block in its note, tagged on disk too.
    widget_id: str | None = Field(default=None, pattern=_WIDGET_ID)
    space_id: int = 1
    note_path: str | None = None

    @field_validator("alias")
    @classmethod
    def _alias_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("alias must not be blank")
        return value.strip()


class VoiceUntagRequest(BaseModel):
    """`POST /api/voice/untag-participant`: set a named speaker of a recording back to unidentified."""

    speaker_id: str = Field(min_length=1, max_length=64)
    # The widget's data as the page has it, returned untagged.
    block: dict[str, Any] = Field(default_factory=dict)
    # The widget's block in its note, untagged on disk too.
    widget_id: str | None = Field(default=None, pattern=_WIDGET_ID)
    space_id: int = 1
    note_path: str | None = None


class VoiceTagResponse(BaseModel):
    block: dict[str, Any]
    note_updated: bool = False
    has_untagged: bool = False
    contact: dict[str, Any]


class NoteTitleSuggestRequest(BaseModel):
    # The note's markdown body as the editor holds it, saved or not.
    content: str = Field(..., max_length=200_000)


class NoteTitleSuggestResponse(BaseModel):
    title: str | None = None
