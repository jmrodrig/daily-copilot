export type NoteState = "draft" | "published";
export type NoteSummary = { path: string; title: string; state: NoteState };
export type NoteRecent = NoteSummary & { tags: string[]; modified: string };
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

export type Space = { id: number; name: string; status_colors?: Record<string, string> };
export type ProjectOption = { id: number; code: string; name: string; color: string | null; folder_path: string | null };

export type TaskStatus = "backlog" | "todo" | "in_progress" | "in_review" | "blocked" | "done" | "archived";
export type TaskPriority = "low" | "normal" | "high" | "urgent";
export type TaskItem = {
  id: number;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: string | null;
  assignees?: string[];
  deadline: string | null;
  project_id: number | null;
  project_code: string | null;
  project_color: string | null;
  note_path: string | null;
};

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
