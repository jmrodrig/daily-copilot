import { useEffect, useRef } from "react";

import { getJson, sendJson } from "./api";
import { PRIORITY_LABELS, STATUS_LABELS } from "./types";
import type { CustomFieldValue, ProjectOption, StatusFlow, TaskCreate, TaskDependencies, TaskItem, TaskPatch, TaskPriority, TaskStatus } from "./types";

/** The server's task with every list field present (older rows and fixtures may leave them out). */
export function normTask(t: TaskItem): TaskItem {
  const assignees = t.assignees?.length ? t.assignees : t.assignee ? [t.assignee] : [];
  return {
    ...t,
    assignees,
    assignee: assignees[0] ?? null,
    start_date: t.start_date ?? null,
    tags: t.tags ?? [],
    comments: t.comments ?? [],
    custom_fields: t.custom_fields ?? {},
    is_milestone: !!t.is_milestone,
    description: t.description ?? "",
  };
}

/** Every status, in workflow order. */
export const STATUSES = Object.keys(STATUS_LABELS) as TaskStatus[];
export const PRIORITIES = Object.keys(PRIORITY_LABELS) as TaskPriority[];
export const PRIORITY_RANK: Record<TaskPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
const STATUS_RANK = Object.fromEntries(STATUSES.map((s, i) => [s, i])) as Record<TaskStatus, number>;

/** The Kanban columns, left to right (the same as the desktop's). */
export const BOARD_COLUMNS: { status: TaskStatus; label: string }[] = [
  { status: "todo", label: "To do" },
  { status: "blocked", label: "Blocked" },
  { status: "in_progress", label: "In progress" },
  { status: "in_review", label: "In review" },
  { status: "done", label: "Done" },
];

/** The statuses a task in `current` may move to under a space's status flow, `current` included, in workflow order. */
export function allowedStatuses(flow: StatusFlow | null | undefined, current: TaskStatus): TaskStatus[] {
  const targets = flow?.[current];
  if (!targets) return STATUSES;
  return STATUSES.filter((s) => s === current || s in targets);
}

export function commentRequested(flow: StatusFlow | null | undefined, from: TaskStatus, to: TaskStatus): boolean {
  return from !== to && flow?.[from]?.[to] === true;
}

export const statusChangeComment = (from: TaskStatus, to: TaskStatus, comment: string) => `Status: ${STATUS_LABELS[from]} → ${STATUS_LABELS[to]}\n\n${comment.trim()}`;

/** Most pressing priority first, then soonest due (none last), then oldest. */
export function compareKanbanTasks(a: TaskItem, b: TaskItem): number {
  const priority = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (priority !== 0) return priority;
  if (a.deadline !== b.deadline) {
    if (!a.deadline) return 1;
    if (!b.deadline) return -1;
    return a.deadline < b.deadline ? -1 : 1;
  }
  return a.id - b.id;
}

export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const isOverdue = (t: Pick<TaskItem, "deadline" | "status">) => !!t.deadline && t.deadline < todayIso() && t.status !== "done" && t.status !== "archived";

export type SortKey = "due" | "priority" | "status" | "title";
export type SortSpec = { key: SortKey; dir: "asc" | "desc" };
export const SORT_LABELS: Record<SortKey, string> = { due: "Due date", priority: "Priority", status: "Status", title: "Title" };
export const DEFAULT_SORT: SortSpec = { key: "due", dir: "asc" };

/** Client-side sort; tasks without a due date sort last in either direction, ties fall back to the board order. */
export function sortTasks(tasks: TaskItem[], sort: SortSpec): TaskItem[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...tasks].sort((a, b) => {
    let c = 0;
    if (sort.key === "due") {
      if (a.deadline !== b.deadline) {
        if (!a.deadline) return 1;
        if (!b.deadline) return -1;
        c = (a.deadline < b.deadline ? -1 : 1) * sign;
      }
    } else if (sort.key === "priority") c = (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]) * sign;
    else if (sort.key === "status") c = (STATUS_RANK[a.status] - STATUS_RANK[b.status]) * sign;
    else c = a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) * sign;
    return c || compareKanbanTasks(a, b);
  });
}

export const taskAssignees = (t: Pick<TaskItem, "assignee" | "assignees">) => (t.assignees?.length ? t.assignees : t.assignee ? [t.assignee] : []);
/** A status may start a card unless the space's status flow never mentions it. */
export function canCreateIn(flow: StatusFlow | null | undefined, status: TaskStatus): boolean {
  if (!flow || !Object.keys(flow).length) return true;
  return status in flow || Object.values(flow).some((targets) => targets && status in targets);
}
export const assigneesPatch = (names: string[]): Pick<TaskPatch, "assignee" | "assignees"> => ({ assignees: names, assignee: names[0] ?? null });

/** Client-side search over title, project, status, assignees, `#tag`s and custom-field values. */
export function matchesSearch(t: TaskItem, q: string, schema: { id: string; name: string }[] | undefined): boolean {
  if (!q.trim()) return true;
  const fields = Object.entries(t.custom_fields).map(([id, v]) => `${schema?.find((f) => f.id === id)?.name ?? ""} ${fieldText(v)}`);
  const hay = [t.title, t.project_code ?? "", STATUS_LABELS[t.status], ...taskAssignees(t), ...t.tags, ...fields].join("\n");
  return matchesKeywords(hay, q, true);
}

/** Every whitespace-separated word of `query` appears somewhere in `haystack`, in any order (case-insensitive). `stripHash` lets `#tag` match `tag`. */
export function matchesKeywords(haystack: string, query: string, stripHash = false): boolean {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((tok) => (stripHash ? tok.replace(/^#+/, "") : tok))
    .filter(Boolean);
  if (!tokens.length) return true;
  const text = haystack.toLowerCase();
  return tokens.every((tok) => text.includes(tok));
}

/** A value of a custom field as readable text. */
export const fieldText = (v: CustomFieldValue | undefined | null) => (v === undefined || v === null ? "" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v));

// ---- Events -----------------------------------------------------------------------------------------------------------
export const TASK_CHANGED = "copilot:task-changed";
export type TaskChange = { id: number; task?: TaskItem; deleted?: boolean; source: string };
export const announceTaskChange = (change: TaskChange) => window.dispatchEvent(new CustomEvent<TaskChange>(TASK_CHANGED, { detail: change }));
export const LINKS_CHANGED = "copilot:links-changed";
export const announceLinksChange = () => window.dispatchEvent(new Event(LINKS_CHANGED));

function useWindowEvent<T>(name: string, listener: (detail: T) => void) {
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => {
    const handle = (e: Event) => latest.current((e as CustomEvent<T>).detail);
    window.addEventListener(name, handle);
    return () => window.removeEventListener(name, handle);
  }, [name]);
}
export const useTaskChanges = (listener: (c: TaskChange) => void) => useWindowEvent<TaskChange>(TASK_CHANGED, listener);
export const useLinksChanged = (listener: () => void) => useWindowEvent<void>(LINKS_CHANGED, listener);
export const useViewsChanged = (listener: () => void) => useWindowEvent<void>("copilot:views-changed", listener);

// ---- API --------------------------------------------------------------------------------------------------------------
export const fetchTasks = async (query: string, signal?: AbortSignal) => (await getJson<TaskItem[]>(`/api/tasks?${query}`, signal)).map(normTask);
export const fetchTask = async (id: number, signal?: AbortSignal) => normTask(await getJson<TaskItem>(`/api/tasks/${id}`, signal));

/** `PATCH /api/tasks/{id}` answers with the plain task row (no project code), so the caller merges the patch itself. */
export async function patchTask(id: number, patch: TaskPatch): Promise<void> {
  await sendJson<unknown>("PATCH", `/api/tasks/${id}`, patch);
}

/** The task as the patch leaves it, with the project's code and colour from the space's list. */
export function applyPatch(task: TaskItem, patch: TaskPatch, projects: ProjectOption[]): TaskItem {
  const { custom_fields, ...rest } = patch;
  const next: TaskItem = { ...task, ...(rest as Partial<TaskItem>) };
  if (rest.assignees) next.assignee = rest.assignees[0] ?? null;
  if ("project_id" in patch) {
    const p = projects.find((x) => x.id === patch.project_id);
    next.project_code = p?.code ?? null;
    next.project_color = p?.color ?? null;
  }
  if (custom_fields) {
    const merged = { ...task.custom_fields };
    for (const [k, v] of Object.entries(custom_fields)) {
      if (v === null) delete merged[k];
      else merged[k] = v;
    }
    next.custom_fields = merged;
  }
  return next;
}

export async function bulkUpdateTasks(ids: number[], updates: TaskPatch): Promise<TaskItem[]> {
  const tasks = (await sendJson<TaskItem[]>("POST", "/api/tasks/bulk-update", { task_ids: ids, updates })).map(normTask);
  tasks.forEach((task) => announceTaskChange({ id: task.id, task, source: "list" }));
  return tasks;
}

export async function createTask(body: TaskCreate): Promise<TaskItem> {
  const task = normTask(await sendJson<TaskItem>("POST", "/api/tasks", body));
  announceTaskChange({ id: task.id, task, source: "create" });
  return task;
}

export async function deleteTask(id: number): Promise<void> {
  await sendJson<void>("DELETE", `/api/tasks/${id}`);
  announceTaskChange({ id, deleted: true, source: "sheet" });
}

export async function postComment(id: number, text: string, author: string | null): Promise<TaskItem> {
  return normTask(await sendJson<TaskItem>("POST", `/api/tasks/${id}/comments`, { text, author }));
}
export async function editComment(id: number, commentId: string, text: string): Promise<TaskItem> {
  return normTask(await sendJson<TaskItem>("PATCH", `/api/tasks/${id}/comments/${commentId}`, { text }));
}
export async function removeComment(id: number, commentId: string): Promise<TaskItem> {
  return normTask(await sendJson<TaskItem>("DELETE", `/api/tasks/${id}/comments/${commentId}`));
}

export const fetchDependencies = (id: number, signal?: AbortSignal) => getJson<TaskDependencies>(`/api/tasks/${id}/links`, signal);
export async function createLink(predecessorId: number, successorId: number): Promise<void> {
  await sendJson("POST", "/api/links", { predecessor_id: predecessorId, successor_id: successorId });
  announceLinksChange();
}
export async function deleteLink(linkId: number): Promise<void> {
  await sendJson<void>("DELETE", `/api/links/${linkId}`);
  announceLinksChange();
}
export const fetchTags = (spaceId: number) => getJson<string[]>(`/api/spaces/${spaceId}/tags`).catch(() => [] as string[]);
