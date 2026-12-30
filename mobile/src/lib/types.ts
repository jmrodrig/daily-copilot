export type NoteState = "draft" | "published";
export type NoteSummary = { path: string; title: string; state: NoteState };
export type NotePreviewItem = { kind: "heading" | "text" | "check" | "bullet" | "image" | "widget"; text?: string; checked?: boolean; src?: string; alt?: string };
export type NoteRecent = NoteSummary & { tags: string[]; modified: string; preview?: NotePreviewItem[] };
export type FolderNode = {
  name: string;
  path: string;
  is_project: boolean;
  is_reference: boolean;
  project_id: number | null;
  folders: FolderNode[];
  notes: NoteSummary[];
};
export type TreeResponse = { space_id: number; content: FolderNode; templates: NoteSummary[] };
export type NoteFile = { path: string; frontmatter: Record<string, unknown>; content: string };

export type CustomFieldType = "text" | "number" | "date" | "checkbox" | "dropdown" | "person";
export type CustomFieldDef = { id: string; name: string; type: CustomFieldType; options?: string[]; colors?: Record<string, string>; show_inline?: boolean };
/** Status -> the statuses a task may move to next -> whether that move asks for a comment; `null` allows every move. */
export type StatusFlow = Partial<Record<TaskStatus, Partial<Record<TaskStatus, boolean>>>>;
export type SpaceDefaultFolders = { quick_notes: string; meeting_notes: string };
export type Space = {
  id: number;
  name: string;
  default_folders?: SpaceDefaultFolders;
  status_colors?: Record<string, string>;
  status_flow?: StatusFlow | null;
  custom_fields_schema?: CustomFieldDef[];
};
export type ProjectOption = { id: number; code: string; name: string; color: string | null; folder_path: string | null };

export type TaskStatus = "backlog" | "todo" | "in_progress" | "in_review" | "blocked" | "done" | "archived";
export type TaskPriority = "low" | "normal" | "high" | "urgent";
export type CustomFieldValue = string | number | boolean;
export type TaskComment = { id: string; author: string | null; text: string; created_at: string; updated_at: string | null };
export type TaskItem = {
  id: number;
  space_id?: number;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: string | null;
  assignees: string[];
  start_date: string | null;
  deadline: string | null;
  project_id: number | null;
  project_code: string | null;
  project_color: string | null;
  note_path: string | null;
  is_milestone: boolean;
  tags: string[];
  comments: TaskComment[];
  custom_fields: Record<string, CustomFieldValue>;
};

/** Body of `PATCH /api/tasks/{id}` and of a bulk update's `updates`. */
export type TaskPatch = Partial<Pick<TaskItem, "title" | "description" | "status" | "priority" | "assignee" | "assignees" | "project_id" | "start_date" | "deadline" | "tags" | "note_path" | "is_milestone">> & {
  custom_fields?: Record<string, CustomFieldValue | null>;
};
export type TaskCreate = TaskPatch & { space_id: number; title: string };

export type Person = { id: number; space_id: number; name: string; email: string | null; company: string | null; is_external: boolean; avatar_url: string | null; is_me: boolean; color: string | null };

/** A dependency's other end (`GET /api/tasks/{id}/links`). */
export type TaskLinkItem = { link_id: number; task_id: number; title: string; status: TaskStatus; start_date: string | null; deadline: string | null; conflict: boolean; conflict_reason: string | null };
export type TaskDependencies = { blocked_by: TaskLinkItem[]; blocks: TaskLinkItem[] };

export const STATUS_LABELS: Record<TaskStatus, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  blocked: "Blocked",
  done: "Done",
  archived: "Archived",
};
export const PRIORITY_LABELS: Record<TaskPriority, string> = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };

const DEFAULT_STATUS_COLORS: Record<TaskStatus, string> = {
  backlog: "#94a3b8",
  todo: "#97a5ae",
  in_progress: "#6cb6ea",
  in_review: "#b7a3f2",
  blocked: "#ef6461",
  done: "#56c8a8",
  archived: "#97a5ae",
};
/** A status's colour in a space: its own pick (`Space.status_colors`), else the default. */
export const statusColor = (colors: Record<string, string> | undefined, status: TaskStatus) => colors?.[status] ?? DEFAULT_STATUS_COLORS[status];

/** Everyone on a task: its `assignees`, or its lone `assignee`. */
export const taskAssignees = (t: Pick<TaskItem, "assignee" | "assignees">) => (t.assignees?.length ? t.assignees : t.assignee ? [t.assignee] : []);
