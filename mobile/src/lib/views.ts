import { getJson, sendJson } from "./api";
import { canCreateIn, STATUSES, todayIso } from "./tasksApi";
import type { CustomFieldValue, Person, Space, TaskPriority, TaskStatus } from "./types";

// Saved task views (see TaskView and TaskViewFilters in backend/schemas.py). The companion shows list, backlog and kanban
// views only: a `gantt` view is dropped the moment the list is fetched, so no picker or duplicate flow can ever reach one.
export type ViewType = "kanban" | "backlog" | "gantt" | "list";

export type ViewFilters = {
  project_id: number[];
  assignee: string[];
  tag: string | null;
  custom_fields: Record<string, string>;
  has_deadline: boolean | null;
  has_start_date: boolean | null;
  due_after: string | null;
  due_before: string | null;
  priority: TaskPriority[];
  status: TaskStatus[];
  is_gantt_task: boolean | null;
  is_milestone: boolean | null;
  has_note: boolean | null;
  start_after: string | null;
  start_before: string | null;
  gantt_color_by: string | null;
};

/** Filters as the server sends them, where a multi-select filter that is off is `null`. */
export type SavedFilters = Omit<ViewFilters, "project_id" | "assignee" | "priority" | "status"> & {
  project_id: number[] | null;
  assignee: string[] | null;
  priority: TaskPriority[] | null;
  status: TaskStatus[] | null;
};

export type TaskView = { id: number; space_id: number; name: string; view_type: ViewType; filters: SavedFilters };

export const NO_FILTERS: ViewFilters = {
  project_id: [],
  assignee: [],
  tag: null,
  custom_fields: {},
  has_deadline: null,
  has_start_date: null,
  due_after: null,
  due_before: null,
  priority: [],
  status: [],
  is_gantt_task: null,
  is_milestone: null,
  has_note: null,
  start_after: null,
  start_before: null,
  gantt_color_by: null,
};

const ADVANCED_FLAGS = ["has_deadline", "has_start_date", "due_after", "due_before", "is_gantt_task", "is_milestone", "has_note", "start_after", "start_before"] as const;
const ADVANCED_LISTS = ["priority", "status"] as const;

export function fromSaved(filters: Partial<SavedFilters> | null | undefined): ViewFilters {
  const f = filters ?? {};
  return {
    ...NO_FILTERS,
    ...f,
    custom_fields: f.custom_fields ?? {},
    project_id: f.project_id ?? [],
    assignee: f.assignee ?? [],
    priority: f.priority ?? [],
    status: f.status ?? [],
  };
}

function sameValues<T>(a: readonly T[], b: readonly T[]) {
  const set = new Set(a);
  return set.size === new Set(b).size && b.every((v) => set.has(v));
}

export function sameFilters(a: ViewFilters, b: ViewFilters): boolean {
  const ka = Object.keys(a.custom_fields);
  return (
    sameValues(a.project_id, b.project_id) &&
    sameValues(a.assignee, b.assignee) &&
    a.tag === b.tag &&
    a.gantt_color_by === b.gantt_color_by &&
    ka.length === Object.keys(b.custom_fields).length &&
    ka.every((k) => k in b.custom_fields && a.custom_fields[k] === b.custom_fields[k]) &&
    ADVANCED_FLAGS.every((k) => a[k] === b[k]) &&
    ADVANCED_LISTS.every((k) => sameValues<string>(a[k], b[k]))
  );
}

/** How many filters are set besides project and assignee (the `+ Filters` badge). */
export function moreFilterCount(f: ViewFilters, archived = false): number {
  return (
    Object.keys(f.custom_fields).length +
    (f.tag !== null ? 1 : 0) +
    ADVANCED_FLAGS.filter((k) => k !== "is_gantt_task" && f[k] !== null).length +
    ADVANCED_LISTS.filter((k) => f[k].length > 0).length +
    (archived ? 1 : 0)
  );
}

/** Query string for `GET /api/tasks`: the space plus the filters. Archived tasks are left out unless `includeArchived`. */
export function taskQuery(spaceId: number, filters: ViewFilters, includeArchived = false): string {
  const params = new URLSearchParams({ space_id: String(spaceId) });
  if (includeArchived) params.set("include_archived", "true");
  for (const id of filters.project_id) params.append("project_id", String(id));
  // An empty assignee asks for unassigned tasks.
  for (const name of filters.assignee) params.append("assignee", name);
  if (filters.tag !== null) params.set("tag", filters.tag);
  for (const [id, value] of Object.entries(filters.custom_fields)) params.append("cf", `${id}:${value}`);
  for (const key of ADVANCED_FLAGS) if (filters[key] !== null) params.set(key, String(filters[key]));
  for (const key of ADVANCED_LISTS) for (const value of filters[key]) params.append(key, value);
  return params.toString();
}

/** Fired after a view is created, renamed, re-filtered or deleted. */
export const VIEWS_CHANGED = "copilot:views-changed";
export const announceViewsChanged = () => window.dispatchEvent(new Event(VIEWS_CHANGED));

export async function fetchViews(spaceId: number, signal?: AbortSignal): Promise<TaskView[]> {
  const views = await getJson<TaskView[]>(`/api/views?space_id=${spaceId}`, signal);
  return views.filter((v) => v.view_type !== "gantt");
}

export async function createView(spaceId: number, name: string, viewType: ViewType, filters: ViewFilters): Promise<TaskView> {
  const view = await sendJson<TaskView>("POST", "/api/views", { space_id: spaceId, name, view_type: viewType, filters });
  announceViewsChanged();
  return view;
}

/**
 * Read-modify-write: only the name and the filters the companion edits are replaced. The Gantt-only settings
 * (`is_gantt_task`, `gantt_color_by`) always come from the view as it was fetched, so a desktop Gantt setup survives.
 */
export async function updateView(original: TaskView, changes: { name?: string; filters?: ViewFilters }): Promise<TaskView> {
  const body: { name?: string; filters?: ViewFilters } = {};
  if (changes.name !== undefined) body.name = changes.name;
  if (changes.filters) {
    body.filters = { ...changes.filters, is_gantt_task: original.filters.is_gantt_task ?? null, gantt_color_by: original.filters.gantt_color_by ?? null };
  }
  const view = await sendJson<TaskView>("PUT", `/api/views/${original.id}`, body);
  announceViewsChanged();
  return view;
}

export async function deleteView(id: number): Promise<void> {
  await sendJson<void>("DELETE", `/api/views/${id}`);
  announceViewsChanged();
}

// ---- New tasks, pre-filled from the active view ---------------------------------------------------------------------------------

export type TaskPrefill = {
  project_id: number | null;
  assignees: string[];
  status: TaskStatus;
  priority: TaskPriority;
  tags: string[];
  is_milestone: boolean;
  custom_fields: Record<string, CustomFieldValue>;
  start_date: string | null;
  deadline: string | null;
};

/**
 * The values a new task starts with so that it shows up in the view it was added from: the project, assignees, status,
 * priority, tag, milestone flag, space fields and dates the filters pin down. With no assignee filter the task is yours.
 * The Gantt settings (`is_gantt_task`, `gantt_color_by`) are never read: they are not the companion's to set.
 */
export function prefillTaskFromFilters(filters: ViewFilters, opts: { space?: Space | null; me?: Person | null; lockedStatus?: TaskStatus | null } = {}): TaskPrefill {
  const { space, me, lockedStatus } = opts;
  const named = filters.assignee.filter(Boolean);
  const assignees = named.length ? named : filters.assignee.includes("") ? [] : me?.name ? [me.name] : [];

  const flow = space?.status_flow;
  const single = filters.status.length === 1 && filters.status[0] !== "archived" && canCreateIn(flow, filters.status[0]) ? filters.status[0] : null;
  const fallback = canCreateIn(flow, "todo") ? "todo" : (STATUSES.find((s) => s !== "archived" && canCreateIn(flow, s)) ?? "todo");
  const status: TaskStatus = lockedStatus ?? single ?? fallback;

  const custom_fields: Record<string, CustomFieldValue> = {};
  for (const [id, raw] of Object.entries(filters.custom_fields)) {
    const def = space?.custom_fields_schema?.find((f) => f.id === id);
    if (!def || raw === "" || raw === "*") continue;
    if (def.type === "checkbox") {
      if (raw === "true") custom_fields[id] = true;
    } else if (def.type === "number") {
      const n = Number(raw);
      if (Number.isFinite(n)) custom_fields[id] = n;
    } else custom_fields[id] = raw;
  }

  let deadline = filters.due_before ?? filters.due_after ?? (filters.has_deadline === true ? todayIso() : null);
  let start_date = filters.start_before ?? filters.start_after ?? (filters.has_start_date === true ? todayIso() : null);
  if (start_date && deadline && start_date > deadline) start_date = deadline;

  return {
    project_id: filters.project_id.length === 1 ? filters.project_id[0] : null,
    assignees,
    status,
    priority: filters.priority.length === 1 ? filters.priority[0] : "normal",
    tags: filters.tag ? [filters.tag] : [],
    is_milestone: filters.is_milestone === true,
    custom_fields,
    start_date,
    deadline,
  };
}
