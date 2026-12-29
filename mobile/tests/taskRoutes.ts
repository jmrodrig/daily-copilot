import type { Route } from "@playwright/test";

import { FIELDS_1, FIELDS_2, FLOW, PEOPLE, seedTasks, seedViews, type MockTask } from "./seed";

/** The Tasks side of the mocked backend: state on the Mock, handlers for the endpoints Milestone 2 calls. */
export class TaskState {
  tasks: MockTask[] = seedTasks();
  views = seedViews();
  links: { id: number; predecessor_id: number; successor_id: number }[] = [
    { id: 1, predecessor_id: 12, successor_id: 14 },
    { id: 2, predecessor_id: 14, successor_id: 20 },
    { id: 3, predecessor_id: 18, successor_id: 14 },
  ];
  nextId = 100;
  /** Fail the next N PATCH /api/tasks/{id} calls. */
  failPatch = 0;
  failComment = false;
  /** Fail the next N task creations. */
  failCreate = 0;
  /** Fail the next N bulk updates. */
  failBulk = 0;
  /** A task id that may not become a predecessor (the server would see a loop). */
  loopWith = 0;
  /** Delay (ms) on GET /api/tasks. */
  tasksDelay = 0;
  failViews = false;
  /** Bodies the companion sent to /api/views (POST/PUT) and the bulk updates it sent. */
  viewWrites: { method: string; url: string; body: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  bulk: { ids: number[]; updates: Record<string, unknown> }[] = [];
  spaces = [
    { id: 1, name: "Naval Architecture", status_colors: {}, status_flow: FLOW, custom_fields_schema: FIELDS_1 },
    { id: 2, name: "Home Lab", status_colors: {}, status_flow: null, custom_fields_schema: FIELDS_2 },
  ];
  get(id: number) {
    return this.tasks.find((x) => x.id === id);
  }
}

type J = (route: Route, body: unknown, status?: number) => Promise<void>;

const sync = (task: MockTask) => {
  if (task.assignees.length) task.assignee = task.assignees[0];
  else if (task.assignee) task.assignees = [task.assignee];
  else task.assignee = null;
};

function applyUpdates(state: TaskState, task: MockTask, u: Record<string, unknown>) {
  const projects: Record<number, [string, string]> = { 1: ["C7801", "#6CB6EA"], 2: ["R5301", "#B7A3F2"] };
  for (const [k, v] of Object.entries(u)) {
    if (k === "custom_fields") {
      for (const [id, val] of Object.entries(v as Record<string, unknown>)) {
        if (val === null) delete task.custom_fields[id];
        else task.custom_fields[id] = val;
      }
    } else if (k === "assignees") {
      task.assignees = v as string[];
      task.assignee = task.assignees[0] ?? null;
    } else if (k === "assignee") {
      if (!("assignees" in u)) task.assignees = v ? [v as string] : [];
      task.assignee = (v as string | null) ?? null;
    } else task[k] = v;
  }
  if ("project_id" in u) {
    const p = projects[u.project_id as number];
    task.project_code = p?.[0] ?? null;
    task.project_color = p?.[1] ?? null;
  }
  sync(task);
  void state;
}

const listParam = (q: URLSearchParams, k: string) => (q.has(k) ? q.getAll(k) : null);

function matches(state: TaskState, task: MockTask, q: URLSearchParams): boolean {
  if (task.space_id !== Number(q.get("space_id") ?? 1)) return false;
  const projects = listParam(q, "project_id");
  if (projects && !projects.includes(String(task.project_id))) return false;
  const assignee = listParam(q, "assignee");
  if (assignee && !assignee.some((a) => (a === "" ? !task.assignees.length : task.assignees.includes(a)))) return false;
  const status = listParam(q, "status");
  if (status) {
    if (!status.includes(task.status)) return false;
  } else if (task.status === "archived" && q.get("include_archived") !== "true") return false;
  const priority = listParam(q, "priority");
  if (priority && !priority.includes(task.priority)) return false;
  if (q.has("note_path") && task.note_path !== q.get("note_path")) return false;
  if (q.has("tag") && !task.tags.includes(q.get("tag")!)) return false;
  const flag = (k: string) => (q.has(k) ? q.get(k) === "true" : null);
  const hd = flag("has_deadline");
  if (hd !== null && !!task.deadline !== hd) return false;
  const hs = flag("has_start_date");
  if (hs !== null && !!task.start_date !== hs) return false;
  const ms = flag("is_milestone");
  if (ms !== null && task.is_milestone !== ms) return false;
  const hn = flag("has_note");
  if (hn !== null && !!task.note_path !== hn) return false;
  const gt = flag("is_gantt_task");
  if (gt !== null && task.is_gantt_task !== gt) return false;
  if (q.get("due_after") && !(task.deadline && task.deadline >= q.get("due_after")!)) return false;
  if (q.get("due_before") && !(task.deadline && task.deadline <= q.get("due_before")!)) return false;
  for (const cf of q.getAll("cf")) {
    const at = cf.indexOf(":");
    const id = cf.slice(0, at);
    const want = cf.slice(at + 1);
    const v = task.custom_fields[id];
    const field = [...FIELDS_1, ...FIELDS_2].find((f) => f.id === id);
    if (want === "") {
      if (v !== undefined && v !== false) return false;
    } else if (want === "*") {
      if (v === undefined || v === false) return false;
    } else if (field?.type === "checkbox") {
      if (String(v === true) !== want) return false;
    } else if (String(v) !== want) return false;
  }
  void state;
  return true;
}

const dep = (state: TaskState, link: { id: number }, other: MockTask, mine: MockTask, asSuccessor: boolean) => {
  const pred = asSuccessor ? other : mine;
  const succ = asSuccessor ? mine : other;
  const conflict = !!pred.deadline && !!succ.start_date && succ.start_date < pred.deadline;
  void state;
  return {
    link_id: link.id,
    task_id: other.id,
    title: other.title,
    status: other.status,
    start_date: other.start_date,
    deadline: other.deadline,
    conflict,
    conflict_reason: conflict ? `Starts ${succ.start_date}, before “${pred.title}” is due (${pred.deadline})` : null,
  };
};

/** Handles Milestone 2's endpoints; returns false when the request is not one of them. */
export async function handleTaskApi(state: TaskState, route: Route, p: string, method: string, q: URLSearchParams, body: any, json: J): Promise<boolean> { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (p === "/api/spaces" && method === "GET") return void (await json(route, state.spaces)), true;
  if (p === "/api/people") return void (await json(route, PEOPLE.filter((x) => x.space_id === Number(q.get("space_id") ?? 1)))), true;

  // ---- Views ----
  if (p === "/api/views" && method === "GET") {
    if (state.failViews) return void (await json(route, { detail: "views boom" }, 500)), true;
    return void (await json(route, state.views.filter((v) => v.space_id === Number(q.get("space_id") ?? 1)))), true;
  }
  if (p === "/api/views" && method === "POST") {
    state.viewWrites.push({ method, url: p, body });
    const view = { id: state.nextId++, space_id: body.space_id, name: body.name, view_type: body.view_type, filters: { ...body.filters } };
    state.views.push(view);
    return void (await json(route, view, 201)), true;
  }
  const vm = /^\/api\/views\/(\d+)$/.exec(p);
  if (vm) {
    const view = state.views.find((v) => v.id === Number(vm[1]));
    if (!view) return void (await json(route, { detail: "No view" }, 404)), true;
    if (method === "PUT") {
      state.viewWrites.push({ method, url: p, body });
      if (body.name !== undefined) view.name = body.name;
      if (body.filters) view.filters = { ...body.filters };
      return void (await json(route, view)), true;
    }
    if (method === "DELETE") {
      state.views = state.views.filter((v) => v.id !== view.id);
      return void (await route.fulfill({ status: 204 })), true;
    }
  }

  // ---- Tasks ----
  if (p === "/api/tasks" && method === "GET") {
    if (state.tasksDelay) await new Promise((r) => setTimeout(r, state.tasksDelay));
    const list = state.tasks.filter((task) => matches(state, task, q));
    list.sort((a, b) => (a.deadline === b.deadline ? a.id - b.id : !a.deadline ? 1 : !b.deadline ? -1 : a.deadline < b.deadline ? -1 : 1));
    return void (await json(route, list)), true;
  }
  if (p === "/api/tasks" && method === "POST") {
    if (state.failCreate > 0) {
      state.failCreate--;
      return void (await json(route, { detail: "create boom" }, 500)), true;
    }
    const task: MockTask = {
      id: state.nextId++,
      space_id: body.space_id,
      title: body.title,
      description: body.description ?? "",
      status: body.status ?? "backlog",
      priority: body.priority ?? "normal",
      assignees: body.assignees ?? [],
      assignee: null,
      start_date: body.start_date ?? null,
      deadline: body.deadline ?? null,
      project_id: null,
      project_code: null,
      project_color: null,
      is_milestone: body.is_milestone ?? false,
      is_gantt_task: false,
      completion_percent: 0,
      tags: body.tags ?? [],
      note_path: body.note_path ?? null,
      comments: [],
      custom_fields: body.custom_fields ?? {},
    };
    applyUpdates(state, task, { project_id: body.project_id ?? null });
    sync(task);
    state.tasks.push(task);
    return void (await json(route, task, 201)), true;
  }
  if (p === "/api/tasks/bulk-update" && method === "POST") {
    state.bulk.push({ ids: body.task_ids, updates: body.updates });
    if (state.failBulk > 0) {
      state.failBulk--;
      return void (await json(route, { detail: "bulk boom" }, 500)), true;
    }
    const out = body.task_ids.map((id: number) => state.get(id)).filter(Boolean) as MockTask[];
    for (const task of out) applyUpdates(state, task, body.updates);
    return void (await json(route, out)), true;
  }
  const lm = /^\/api\/tasks\/(\d+)\/links$/.exec(p);
  if (lm) {
    const me = state.get(Number(lm[1]))!;
    const blocked_by = state.links.filter((l) => l.successor_id === me.id).map((l) => dep(state, l, state.get(l.predecessor_id)!, me, true));
    const blocks = state.links.filter((l) => l.predecessor_id === me.id).map((l) => dep(state, l, state.get(l.successor_id)!, me, false));
    return void (await json(route, { blocked_by, blocks })), true;
  }
  const cm = /^\/api\/tasks\/(\d+)\/comments(?:\/([\w-]+))?$/.exec(p);
  if (cm) {
    const task = state.get(Number(cm[1]));
    if (!task) return void (await json(route, { detail: "No task" }, 404)), true;
    if (state.failComment) return void (await json(route, { detail: "comment boom" }, 500)), true;
    if (method === "POST") task.comments.push({ id: `n${state.nextId++}`, author: body.author ?? null, text: String(body.text).trim(), created_at: "2026-12-28T10:30:00", updated_at: null });
    else if (method === "PATCH") Object.assign(task.comments.find((c: MockTask) => c.id === cm[2])!, { text: String(body.text).trim(), updated_at: "2026-12-28T10:31:00" });
    else if (method === "DELETE") task.comments = task.comments.filter((c: MockTask) => c.id !== cm[2]);
    return void (await json(route, task)), true;
  }
  const tm = /^\/api\/tasks\/(\d+)$/.exec(p);
  if (tm) {
    const task = state.get(Number(tm[1]));
    if (!task) return void (await json(route, { detail: "No task" }, 404)), true;
    if (method === "GET") return void (await json(route, task)), true;
    if (method === "PATCH") {
      if (state.failPatch > 0) {
        state.failPatch--;
        return void (await json(route, { detail: "save boom" }, 500)), true;
      }
      applyUpdates(state, task, body);
      return void (await json(route, task)), true;
    }
    if (method === "DELETE") {
      state.tasks = state.tasks.filter((x) => x.id !== task.id);
      state.links = state.links.filter((l) => l.predecessor_id !== task.id && l.successor_id !== task.id);
      return void (await route.fulfill({ status: 204 })), true;
    }
  }
  if (p === "/api/links" && method === "POST") {
    if (body.predecessor_id === body.successor_id) return void (await json(route, { detail: "A task can't depend on itself" }, 400)), true;
    if (body.predecessor_id === state.loopWith) return void (await json(route, { detail: "That link would create a loop of dependencies" }, 409)), true;
    if (state.links.some((l) => l.predecessor_id === body.successor_id && l.successor_id === body.predecessor_id)) return void (await json(route, { detail: "That link would create a loop of dependencies" }, 409)), true;
    const link = { id: state.nextId++, predecessor_id: body.predecessor_id, successor_id: body.successor_id };
    state.links.push(link);
    return void (await json(route, { ...link, type: "finish_to_start", lag_days: 0, conflict: false, conflict_reason: null }, 201)), true;
  }
  const dl = /^\/api\/links\/(\d+)$/.exec(p);
  if (dl && method === "DELETE") {
    state.links = state.links.filter((l) => l.id !== Number(dl[1]));
    return void (await route.fulfill({ status: 204 })), true;
  }
  return false;
}
