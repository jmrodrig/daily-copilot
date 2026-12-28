import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Archive, ChevronDown, Close, Dots, Plus, Search } from "../components/icons";
import { Button, useToast } from "../components/ui";
import { isNetworkError, message } from "../lib/api";
import { useConnection } from "../lib/connection";
import { usePeople } from "../lib/people";
import { useLayerHistory } from "../lib/platform";
import { useSpace } from "../lib/space";
import {
  bulkUpdateTasks,
  createTask,
  DEFAULT_SORT,
  fetchTasks,
  matchesSearch,
  postComment,
  SORT_LABELS,
  sortTasks,
  statusChangeComment,
  TASK_CHANGED,
  useViewsChanged,
  type SortSpec,
  type TaskChange,
} from "../lib/tasksApi";
import { STATUS_LABELS, type TaskItem, type TaskPatch, type TaskStatus } from "../lib/types";
import { createView, deleteView, fetchViews, fromSaved, moreFilterCount, NO_FILTERS, sameFilters, taskQuery, updateView, type TaskView, type ViewFilters } from "../lib/views";
import BulkEditSheet, { type BulkChanges } from "./BulkEditSheet";
import { ConfirmSheet, PromptSheet, StatusMoveSheet } from "./Pickers";
import TaskDetailSheet from "./TaskDetailSheet";
import { AssigneeFilterSheet, FiltersSheet, ProjectFilterSheet, SortSheet } from "./TaskFilterSheets";
import TaskKanbanView, { boardColumns, type ColumnId } from "./TaskKanbanView";
import TaskListView, { EmptyState, ErrorState, ListSkeleton } from "./TaskListView";
import { SaveViewSheet, ViewActionsSheet, ViewPickerSheet } from "./ViewSheets";
import { FieldLabel } from "./bits";
import Sheet, { SheetHeader } from "../components/Sheet";

export type OpenNote = (path: string, returnTo: { tab: "tasks"; taskId: number }) => void;
type Mode = "list" | "board";
type Choice = number | "adhoc" | undefined;

const LS = "copilot.mobile.tasks";
const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode: the choice just isn't remembered */
  }
};
const readSort = (key: string): SortSpec => {
  try {
    const s = JSON.parse(read(key) ?? "null") as SortSpec | null;
    if (s && s.key in SORT_LABELS && (s.dir === "asc" || s.dir === "desc")) return s;
  } catch {
    /* fall through */
  }
  return DEFAULT_SORT;
};

/** The Tasks tab. Mounted for the life of the app (hidden when another tab is up) so its scroll, filters, column and selection survive tab switches; a space change remounts it clean. */
export default function TasksTab({ hidden, reopen, onOpenNote }: { hidden: boolean; reopen: { taskId: number; n: number } | null; onOpenNote: OpenNote }) {
  const { spaceId } = useSpace();
  return <TasksInner key={spaceId} spaceId={spaceId} hidden={hidden} reopen={reopen} onOpenNote={onOpenNote} />;
}

type Sheets =
  | { kind: "views" | "save" | "view-actions" | "project" | "assignee" | "filters" | "sort" | "bulk" | "archive" | "delete-view" | "defaults" }
  | { kind: "rename-view" }
  | { kind: "move"; task: TaskItem };

function TasksInner({ spaceId, hidden, reopen, onOpenNote }: { spaceId: number; hidden: boolean; reopen: { taskId: number; n: number } | null; onOpenNote: OpenNote }) {
  const { space, projects } = useSpace();
  const { people, me } = usePeople(spaceId);
  const toast = useToast();
  const offline = useConnection() === "offline";

  // ---- Mode, views, filters --------------------------------------------------------------------------------------------
  const [mode, setModeState] = useState<Mode>(() => (read(`${LS}.mode.${spaceId}`) === "board" ? "board" : "list"));
  const [views, setViews] = useState<TaskView[] | null>(null);
  const [choice, setChoice] = useState<Record<Mode, Choice>>(() => {
    const get = (m: Mode): Choice => {
      const v = read(`${LS}.view.${spaceId}.${m}`);
      return v === "adhoc" ? "adhoc" : v && Number(v) ? Number(v) : undefined;
    };
    return { list: get("list"), board: get("board") };
  });
  const [edit, setEdit] = useState<ViewFilters | null>(null);
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [sheet, setSheet] = useState<Sheets | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);

  const loadViews = useCallback(() => {
    fetchViews(spaceId)
      .then(setViews)
      .catch(() => setViews((v) => v ?? []));
  }, [spaceId]);
  useEffect(loadViews, [loadViews]);
  useViewsChanged(loadViews);

  const modeViews = useMemo(() => (views ?? []).filter((v) => (mode === "board" ? v.view_type === "kanban" : v.view_type === "list" || v.view_type === "backlog")), [views, mode]);
  const stored = choice[mode];
  const activeView = stored === "adhoc" ? null : (modeViews.find((v) => v.id === stored) ?? (stored === undefined ? (modeViews[0] ?? null) : null));
  const base = useMemo(() => (activeView ? fromSaved(activeView.filters) : NO_FILTERS), [activeView]);
  const filters = edit ?? base;
  const dirty = edit !== null && !sameFilters(edit, base);

  const setMode = (m: Mode) => {
    if (m === mode) return;
    write(`${LS}.mode.${spaceId}`, m);
    setModeState(m);
    setEdit(null);
    setSelection(new Set());
  };
  const pickView = (id: number | null) => {
    write(`${LS}.view.${spaceId}.${mode}`, id === null ? "adhoc" : String(id));
    setChoice((c) => ({ ...c, [mode]: id === null ? "adhoc" : id }));
    setEdit(null);
    setSelection(new Set());
    setArchived(false);
  };

  // ---- Sort (this phone only: the backend keeps no sort) ------------------------------------------------------------------
  const sortKey = `${LS}.sort.${spaceId}.${activeView ? activeView.id : `adhoc-${mode}`}`;
  const [sort, setSortState] = useState<SortSpec>(() => readSort(sortKey));
  const lastSortKey = useRef(sortKey);
  if (lastSortKey.current !== sortKey) {
    lastSortKey.current = sortKey;
    setSortState(readSort(sortKey));
  }
  const setSort = (s: SortSpec) => {
    write(sortKey, JSON.stringify(s));
    setSortState(s);
  };

  // ---- Tasks -----------------------------------------------------------------------------------------------------------
  const query = taskQuery(spaceId, filters, archived);
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const refetch = useCallback(() => setNonce((n) => n + 1), []);
  useEffect(() => {
    if (views === null) return;
    const ctl = new AbortController();
    setError(null);
    fetchTasks(query, ctl.signal)
      .then(setTasks)
      .catch((err) => {
        if (ctl.signal.aborted) return;
        setError(message(err));
      });
    return () => ctl.abort();
  }, [query, nonce, views === null]); // eslint-disable-line react-hooks/exhaustive-deps

  // Edits made elsewhere (the detail sheet, the desktop) show up when the tab or the window comes back.
  const wasHidden = useRef(hidden);
  useEffect(() => {
    if (wasHidden.current && !hidden) {
      refetch();
      loadViews();
    }
    wasHidden.current = hidden;
  }, [hidden, refetch, loadViews]);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  useEffect(() => {
    const on = () => {
      if (document.visibilityState === "visible" && !hiddenRef.current) {
        refetch();
        loadViews();
      }
    };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [refetch, loadViews]);

  // A hidden tab loses its scroll offset in some browsers: remember it and put it back.
  const listScroll = useRef<HTMLDivElement>(null);
  const savedTop = useRef(0);
  useLayoutEffect(() => {
    if (!hidden && listScroll.current) listScroll.current.scrollTop = savedTop.current;
  }, [hidden]);

  useEffect(() => {
    const on = (e: Event) => {
      const c = (e as CustomEvent<TaskChange>).detail;
      if (c.deleted) setTasks((l) => l && l.filter((t) => t.id !== c.id));
      else if (c.task) setTasks((l) => (l ? l.map((t) => (t.id === c.id ? { ...t, ...c.task! } : t)) : l));
      if (c.source === "create") refetch();
    };
    window.addEventListener(TASK_CHANGED, on);
    return () => window.removeEventListener(TASK_CHANGED, on);
  }, [refetch]);

  const patchLocal = (ids: number[], patch: TaskPatch) => {
    const set = new Set(ids);
    setTasks((l) =>
      l
        ? l.map((t) => {
            if (!set.has(t.id)) return t;
            const next = { ...t, ...(patch as Partial<TaskItem>) };
            if ("project_id" in patch) {
              const p = projects.find((x) => x.id === patch.project_id);
              next.project_code = p?.code ?? null;
              next.project_color = p?.color ?? null;
            }
            if (patch.assignees) next.assignee = patch.assignees[0] ?? null;
            return next;
          })
        : l,
    );
  };

  const searched = useMemo(() => (tasks ?? []).filter((t) => matchesSearch(t, search, space?.custom_fields_schema)), [tasks, search, space]);
  const listed = useMemo(() => sortTasks(searched, sort), [searched, sort]);
  const filtered = dirty || !sameFilters(filters, NO_FILTERS) || !!search.trim() || archived;

  const clearFilters = () => {
    setEdit({ ...NO_FILTERS, is_gantt_task: base.is_gantt_task, gantt_color_by: base.gantt_color_by });
    setArchived(false);
    setSearch("");
    setSearchOpen(false);
  };

  // ---- Selection ---------------------------------------------------------------------------------------------------------
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const selecting = selection.size > 0;
  useLayerHistory(selecting, () => setSelection(new Set()));
  const toggle = (id: number) =>
    setSelection((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const selectedTasks = (tasks ?? []).filter((t) => selection.has(t.id));

  // ---- Moves, bulk edits, archive -----------------------------------------------------------------------------------------
  const moveTasks = async (to: TaskStatus, eligible: TaskItem[], comment: string | null) => {
    if (!eligible.length) return;
    const prior = new Map(eligible.map((t) => [t.id, t.status]));
    const ids = eligible.map((t) => t.id);
    patchLocal(ids, { status: to });
    try {
      await bulkUpdateTasks(ids, { status: to });
      if (comment) await Promise.all(eligible.map((t) => postComment(t.id, statusChangeComment(prior.get(t.id)!, to, comment), me?.name ?? null)));
    } catch (err) {
      for (const [id, status] of prior) patchLocal([id], { status });
      throw err;
    }
  };

  const applyBulk = async (c: BulkChanges) => {
    const targets = selectedTasks;
    const ids = targets.map((t) => t.id);
    const patch: TaskPatch = {};
    if (c.priority) patch.priority = c.priority;
    if (c.project_id !== undefined) patch.project_id = c.project_id;
    if (c.assignees) Object.assign(patch, { assignees: c.assignees, assignee: c.assignees[0] ?? null });
    const snapshot = new Map(targets.map((t) => [t.id, t]));
    const rollback = () => setTasks((l) => (l ? l.map((t) => snapshot.get(t.id) ?? t) : l));
    if (Object.keys(patch).length) patchLocal(ids, patch);
    try {
      if (Object.keys(patch).length) await bulkUpdateTasks(ids, patch);
      if (c.status) {
        const flow = space?.status_flow;
        const eligible = targets.filter((t) => t.status !== c.status && (!flow?.[t.status] || c.status! in (flow[t.status] ?? {})));
        await moveTasks(c.status, eligible, c.comment ?? null);
      }
    } catch (err) {
      rollback();
      throw err;
    }
    toast(`Updated ${ids.length} ${ids.length === 1 ? "task" : "tasks"}`);
    setSelection(new Set());
    refetch();
  };

  const archive = async () => {
    const targets = selectedTasks;
    const prior = new Map(targets.map((t) => [t.id, t.status]));
    await bulkUpdateTasks(
      targets.map((t) => t.id),
      { status: "archived" },
    );
    setSelection(new Set());
    setTasks((l) => (archived ? l?.map((t) => (prior.has(t.id) ? { ...t, status: "archived" as TaskStatus } : t)) ?? l : (l?.filter((t) => !prior.has(t.id)) ?? l)));
    toast(`Archived ${targets.length} ${targets.length === 1 ? "task" : "tasks"}`, "ok", {
      label: "Undo",
      onClick: () => {
        // Each task goes back to the status it had: one call per status.
        const groups = new Map<TaskStatus, number[]>();
        for (const [id, st] of prior) groups.set(st, [...(groups.get(st) ?? []), id]);
        void Promise.all([...groups].map(([st, ids]) => bulkUpdateTasks(ids, { status: st }))).then(refetch, (err) => toast(`Couldn't undo: ${message(err)}`, "error"));
      },
    });
  };

  // ---- Adding ------------------------------------------------------------------------------------------------------------
  const [defaults, setDefaults] = useState<{ project?: number | null; assignee?: string | null; status?: TaskStatus }>({});
  const filterProject = filters.project_id.length === 1 ? filters.project_id[0] : null;
  const projectId = defaults.project !== undefined ? defaults.project : filterProject;
  const projectCode = projects.find((p) => p.id === projectId)?.code ?? null;
  const filterAssignee = filters.assignee.length === 1 && filters.assignee[0] ? filters.assignee[0] : null;
  const assignee = defaults.assignee !== undefined ? defaults.assignee : (filterAssignee ?? me?.name ?? null);
  const statusDefault: TaskStatus = defaults.status ?? (filters.status.length === 1 ? filters.status[0] : "todo");

  const addTask = async (title: string, status: TaskStatus, custom: Record<string, string | number | boolean> = {}) => {
    const created = await createTask({ space_id: spaceId, title, status, project_id: projectId, assignees: assignee ? [assignee] : [], custom_fields: custom });
    // Re-read with the current filters: if the new task isn't in them, say so.
    const list = await fetchTasks(query);
    setTasks(list);
    if (!list.some((t) => t.id === created.id)) toast("Added — hidden by current filters", "ok", { label: "Clear filters", onClick: clearFilters });
  };

  // ---- Back-navigation reopen ---------------------------------------------------------------------------------------------
  const lastReopen = useRef(reopen?.n ?? 0);
  useEffect(() => {
    if (reopen && reopen.n !== lastReopen.current) {
      lastReopen.current = reopen.n;
      setOpenId(reopen.taskId);
    }
  }, [reopen]);

  // ---- Board -----------------------------------------------------------------------------------------------------------
  const [column, setColumn] = useState<ColumnId>("todo");
  const [boardJump, setBoardJump] = useState<{ id: ColumnId; n: number } | null>(null);
  const columnOf = (s: TaskStatus): ColumnId => (boardColumns(tasks ?? []).some((c) => c.id === s) ? s : "other");

  // ---- Chrome ------------------------------------------------------------------------------------------------------------
  const viewLabel = activeView ? activeView.name : mode === "board" ? "All tasks (board)" : "All tasks";
  const projectLabel = filters.project_id.length ? `Project: ${projects.find((p) => p.id === filters.project_id[0])?.code ?? filters.project_id[0]}${filters.project_id.length > 1 ? ` +${filters.project_id.length - 1}` : ""}` : "Project";
  const assigneeLabel = filters.assignee.length ? `Assignee: ${filters.assignee[0] || "Unassigned"}${filters.assignee.length > 1 ? ` +${filters.assignee.length - 1}` : ""}` : "Assignee";
  const more = moreFilterCount(filters, archived);
  const setF = (patch: Partial<ViewFilters>) => setEdit({ ...filters, ...patch });
  const closeSheet = () => setSheet(null);

  const loading = tasks === null && !error;

  return (
    <div className="absolute inset-0 flex flex-col" hidden={hidden} data-testid="tasks-tab">
      {selecting ? (
        <div className="chrome flex h-12 flex-none items-center gap-1 border-b border-border bg-surface-panel pl-1 pr-2" data-testid="selection-bar">
          <button type="button" aria-label="Clear selection" onClick={() => setSelection(new Set())} className="flex h-11 items-center gap-1 px-3 text-sm font-medium text-text-primary">
            <Close size={18} /> Clear
          </button>
          <span className="min-w-0 flex-1 truncate text-center font-mono text-sm text-text-primary" role="status">
            {selection.size} selected
          </span>
          <button type="button" onClick={() => setSelection(new Set(listed.map((t) => t.id)))} className="h-11 px-3 text-sm font-medium text-accent">
            Select all
          </button>
        </div>
      ) : (
        <div className="chrome flex h-12 flex-none items-center gap-2 border-b border-border bg-surface-panel px-3">
          <button type="button" aria-haspopup="dialog" aria-label={`View: ${viewLabel}`} onClick={() => setSheet({ kind: "views" })} className="flex h-11 min-w-0 flex-1 items-center gap-2 text-left text-[16px] font-semibold text-text-primary">
            {dirty && <span className="h-1.5 w-1.5 flex-none rounded-full bg-accent" data-testid="dirty-dot" aria-hidden="true" />}
            <span className="min-w-0 truncate">{viewLabel}</span>
            <ChevronDown size={16} className="flex-none text-text-muted" />
          </button>
          <div role="radiogroup" aria-label="Layout" className="flex h-9 flex-none overflow-hidden rounded-lg border border-border-light">
            {(["list", "board"] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={`h-9 w-[58px] text-sm font-medium ${mode === m ? "bg-accent/15 text-accent" : "text-text-secondary"}`}>
                {m === "list" ? "List" : "Board"}
              </button>
            ))}
          </div>
          {activeView && (
            <button type="button" aria-label="View actions" aria-haspopup="dialog" onClick={() => setSheet({ kind: "view-actions" })} className="-mr-2 flex h-11 w-11 flex-none items-center justify-center text-text-secondary">
              <Dots size={20} />
            </button>
          )}
        </div>
      )}

      {!selecting && (
        <div className="chrome flex h-11 flex-none items-center border-b border-border bg-background" data-testid="chip-strip">
          {searchOpen ? (
            <>
              <div className="relative min-w-0 flex-1 pl-3">
                <Search size={18} className="pointer-events-none absolute left-6 top-1/2 -translate-y-1/2 text-text-muted" />
                <input autoFocus type="search" aria-label="Search tasks" placeholder="Search title, project, tag, assignee…" value={search} enterKeyHint="search" onChange={(e) => setSearch(e.target.value)} className="h-10 w-full rounded-lg border border-border-light bg-surface-panel pl-9 pr-3 text-text-primary" />
              </div>
              <button
                type="button"
                aria-label="Close search"
                onClick={() => {
                  setSearch("");
                  setSearchOpen(false);
                }}
                className="flex h-11 w-11 flex-none items-center justify-center text-text-secondary"
              >
                <Close size={20} />
              </button>
            </>
          ) : (
            <>
              <div className="no-scrollbar flex min-w-0 flex-1 items-center overflow-x-auto pl-3" style={{ touchAction: "pan-x" }}>
                <Chip on={filters.project_id.length > 0} onClick={() => setSheet({ kind: "project" })} caret>
                  {projectLabel}
                </Chip>
                <Chip on={filters.assignee.length > 0} onClick={() => setSheet({ kind: "assignee" })} caret>
                  {assigneeLabel}
                </Chip>
                <Chip on={more > 0} onClick={() => setSheet({ kind: "filters" })}>
                  + Filters
                  {more > 0 && <span className="ml-1.5 rounded-full bg-accent px-1.5 font-mono text-xs text-text-onAccent">{more}</span>}
                </Chip>
                <Chip on={false} onClick={() => setSheet({ kind: "sort" })} caret>
                  Sort: {SORT_LABELS[sort.key].replace(" date", "")} {sort.dir === "asc" ? "↑" : "↓"}
                </Chip>
                {dirty && (
                  <Chip on onClick={() => setSheet({ kind: "save" })} outline>
                    Save view
                  </Chip>
                )}
                <span className="w-3 flex-none" />
              </div>
              <button type="button" aria-label="Search tasks" onClick={() => setSearchOpen(true)} className={`flex h-11 w-11 flex-none items-center justify-center ${search ? "text-accent" : "text-text-secondary"}`}>
                <Search size={20} />
              </button>
            </>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        {mode === "list" ? (
          <div ref={listScroll} onScroll={(e) => !hidden && (savedTop.current = e.currentTarget.scrollTop)} className="scroll-y min-h-0 flex-1" data-testid="list-scroll">
            {loading && <ListSkeleton />}
            {error && !tasks && <ErrorState text={error} onRetry={refetch} />}
            {error && tasks && (
              <div role="alert" className="flex items-center gap-2 border-b border-danger/40 bg-danger/10 px-4 py-2 text-sm text-danger">
                <span className="min-w-0 flex-1">Couldn't refresh: {error}</span>
                <button type="button" onClick={refetch} className="h-11 font-medium underline">
                  Retry
                </button>
              </div>
            )}
            {tasks && !listed.length && <EmptyState filtered={filtered} onClear={clearFilters} />}
            {tasks && listed.length > 0 && <TaskListView tasks={listed} people={people} selecting={selecting} selection={selection} onToggle={toggle} onEnterSelect={(id) => setSelection(new Set([id]))} onOpen={setOpenId} />}
          </div>
        ) : loading ? (
          <div className="flex-1">
            <ListSkeleton />
          </div>
        ) : error && !tasks ? (
          <ErrorState text={error} onRetry={refetch} />
        ) : (
          <TaskKanbanView
            tasks={searched}
            people={people}
            initialColumn={column}
            onColumnChange={setColumn}
            onOpen={setOpenId}
            onMove={(task) => setSheet({ kind: "move", task })}
            defaultProject={projectCode}
            scrollTo={boardJump}
            onAdd={(status, title, custom) => addTask(title, status, custom)}
          />
        )}

        {mode === "list" && !selecting && <ListAdder disabled={offline} caption={[projectCode ?? "No project", assignee ?? "Unassigned", STATUS_LABELS[statusDefault].toUpperCase()]} onCaption={() => setSheet({ kind: "defaults" })} onAdd={(title) => addTask(title, statusDefault)} />}
        {mode === "list" && selecting && (
          <div className="chrome flex h-14 flex-none items-center gap-3 border-t border-border bg-surface-panel px-3" data-testid="bulk-bar">
            <Button tone="secondary" className="!h-11 flex-1" disabled={offline} onClick={() => setSheet({ kind: "bulk" })}>
              Bulk edit…
            </Button>
            <Button tone="secondary" className="!h-11 flex-1" disabled={offline} onClick={() => setSheet({ kind: "archive" })}>
              <Archive size={18} /> Archive
            </Button>
          </div>
        )}
      </div>

      {sheet?.kind === "views" && (
        <ViewPickerSheet
          mode={mode}
          views={modeViews}
          activeId={activeView?.id ?? null}
          dirtyId={dirty ? (activeView?.id ?? null) : -1}
          onPick={pickView}
          onCreate={async (name) => {
            const v = await createView(spaceId, name, mode === "board" ? "kanban" : "list", filters);
            await Promise.resolve(loadViews());
            write(`${LS}.view.${spaceId}.${mode}`, String(v.id));
            setChoice((c) => ({ ...c, [mode]: v.id }));
            setEdit(null);
          }}
          onClose={closeSheet}
        />
      )}
      {sheet?.kind === "save" && (
        <SaveViewSheet
          view={activeView}
          onUpdate={async () => {
            await updateView(activeView!, { filters });
            setEdit(null);
            toast("View saved");
          }}
          onSaveNew={async (name) => {
            const v = await createView(spaceId, name, activeView ? (activeView.view_type === "backlog" ? "backlog" : activeView.view_type) : mode === "board" ? "kanban" : "list", filters);
            write(`${LS}.view.${spaceId}.${mode}`, String(v.id));
            setChoice((c) => ({ ...c, [mode]: v.id }));
            setEdit(null);
            toast("View saved");
          }}
          onClose={closeSheet}
        />
      )}
      {sheet?.kind === "view-actions" && activeView && (
        <ViewActionsSheet
          view={activeView}
          onRename={() => setSheet({ kind: "rename-view" })}
          onDuplicate={() => {
            setSheet(null);
            void createView(spaceId, `${activeView.name} (copy)`.slice(0, 64), activeView.view_type, base).then(
              (v) => {
                write(`${LS}.view.${spaceId}.${mode}`, String(v.id));
                setChoice((c) => ({ ...c, [mode]: v.id }));
                setEdit(null);
                toast("View duplicated");
              },
              (err) => toast(message(err), "error"),
            );
          }}
          onDelete={() => setSheet({ kind: "delete-view" })}
          onClose={closeSheet}
        />
      )}
      {sheet?.kind === "rename-view" && activeView && (
        <PromptSheet
          title="Rename view"
          kind="View"
          initial={activeView.name}
          confirmLabel="Rename"
          onSubmit={async (name) => {
            await updateView(activeView, { name });
          }}
          onClose={closeSheet}
        />
      )}
      {sheet?.kind === "delete-view" && activeView && (
        <ConfirmSheet
          title={`Delete “${activeView.name}”?`}
          body="The view is removed on the desktop too. Its tasks are not touched."
          confirmLabel="Delete view"
          danger
          onConfirm={async () => {
            await deleteView(activeView.id);
            localStorage.removeItem(`${LS}.view.${spaceId}.${mode}`);
            setChoice((c) => ({ ...c, [mode]: undefined }));
            setEdit(null);
          }}
          onClose={closeSheet}
        />
      )}
      {sheet?.kind === "project" && <ProjectFilterSheet selected={filters.project_id} onApply={(ids) => setF({ project_id: ids })} onClose={closeSheet} />}
      {sheet?.kind === "assignee" && <AssigneeFilterSheet selected={filters.assignee} onApply={(names) => setF({ assignee: names })} onClose={closeSheet} />}
      {sheet?.kind === "filters" && (
        <FiltersSheet
          filters={filters}
          archived={archived}
          onApply={(f, a) => {
            setEdit(f);
            setArchived(a);
          }}
          onClose={closeSheet}
        />
      )}
      {sheet?.kind === "sort" && <SortSheet sort={sort} onChange={setSort} onClose={closeSheet} />}
      {sheet?.kind === "bulk" && <BulkEditSheet tasks={selectedTasks} onApply={applyBulk} onClose={closeSheet} />}
      {sheet?.kind === "archive" && (
        <ConfirmSheet
          title={`Archive ${selection.size} ${selection.size === 1 ? "task" : "tasks"}?`}
          body="They leave the list; Undo is offered for a few seconds, and Show archived brings them back any time."
          confirmLabel="Archive"
          onConfirm={archive}
          onClose={closeSheet}
        />
      )}
      {sheet?.kind === "move" && (
        <StatusMoveSheet
          tasks={[sheet.task]}
          title="Move to"
          onMove={async (to, eligible, comment) => {
            await moveTasks(to, eligible, comment);
            toast(`Moved to ${STATUS_LABELS[to]}`, "ok", { label: "View", onClick: () => setBoardJump({ id: columnOf(to), n: Date.now() }) });
          }}
          onClose={closeSheet}
        />
      )}
      {sheet?.kind === "defaults" && (
        <Sheet label="New task defaults" onClose={closeSheet} header={<SheetHeader title="New task defaults" kind="Adder" />}>
          <div className="space-y-4 border-t border-border px-4 py-4">
            <div>
              <FieldLabel htmlFor="d-project">Project</FieldLabel>
              <select id="d-project" value={projectId ?? ""} onChange={(e) => setDefaults((d) => ({ ...d, project: e.target.value ? Number(e.target.value) : null }))} className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-[16px] text-text-primary">
                <option value="">No project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <FieldLabel htmlFor="d-assignee">Assignee</FieldLabel>
              <select id="d-assignee" value={assignee ?? ""} onChange={(e) => setDefaults((d) => ({ ...d, assignee: e.target.value || null }))} className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-[16px] text-text-primary">
                <option value="">Unassigned</option>
                {people.map((p) => (
                  <option key={p.id} value={p.name}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <FieldLabel htmlFor="d-status">Status</FieldLabel>
              <select id="d-status" value={statusDefault} onChange={(e) => setDefaults((d) => ({ ...d, status: e.target.value as TaskStatus }))} className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-[16px] text-text-primary">
                {(Object.keys(STATUS_LABELS) as TaskStatus[])
                  .filter((s) => s !== "archived")
                  .map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABELS[s]}
                    </option>
                  ))}
              </select>
            </div>
            <Button className="w-full" onClick={() => closeSheet()}>
              Done
            </Button>
          </div>
        </Sheet>
      )}

      {openId !== null && (
        <TaskDetailSheet
          taskId={openId}
          onClose={() => setOpenId(null)}
          onOpenNote={(path) => {
            const taskId = openId;
            setOpenId(null);
            onOpenNote(path, { tab: "tasks", taskId });
          }}
        />
      )}
    </div>
  );
}

function Chip({ children, on, onClick, caret, outline }: { children: ReactNode; on: boolean; onClick: () => void; caret?: boolean; outline?: boolean }) {
  return (
    <button type="button" onClick={onClick} className="flex h-11 flex-none items-center px-1">
      <span className={`flex h-8 items-center gap-1 whitespace-nowrap rounded-full border px-3 text-sm font-medium ${on ? "border-accent text-accent" : "border-border-light text-text-secondary"} ${on && !outline ? "bg-accent/15" : ""}`}>
        {children}
        {caret && <ChevronDown size={14} className="flex-none" />}
      </span>
    </button>
  );
}

/** The pinned 52px `+ Add task to this list…` bar; open, it is a title field and Add that stay for the next task, with the defaults caption. */
function ListAdder({ caption, onCaption, onAdd, disabled }: { caption: string[]; onCaption: () => void; onAdd: (title: string) => Promise<void>; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  if (!open)
    return (
      <button type="button" disabled={disabled} onClick={() => setOpen(true)} className="flex h-[52px] w-full flex-none items-center gap-2 border-t border-border bg-surface-panel px-4 text-left text-[15px] text-text-secondary disabled:opacity-50" data-testid="list-adder">
        <Plus size={18} className="text-accent" />
        Add task to this list…
      </button>
    );
  const submit = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onAdd(title.trim());
      setTitle("");
      input.current?.focus();
    } catch (err) {
      setError(isNetworkError(err) ? "No connection. Your title is kept." : message(err));
      toast("Couldn't add the task", "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="flex-none border-t border-border bg-surface-panel px-3 pb-1 pt-2"
      data-testid="list-adder-open"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="flex items-center gap-2">
        <input ref={input} autoFocus aria-label="New task title" value={title} placeholder="Task title" enterKeyHint="done" onChange={(e) => setTitle(e.target.value)} className="h-12 min-w-0 flex-1 rounded-xl border border-border-light bg-background px-3 text-text-primary" />
        <Button type="submit" busy={busy} disabled={!title.trim()} className="!h-12 flex-none !px-5">
          Add
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex min-h-11 items-center">
        <button type="button" onClick={onCaption} aria-label={`New task defaults: ${caption.join(", ")}`} className="flex h-11 min-w-0 flex-1 items-center gap-1 text-left font-mono text-xs text-text-muted">
          <span className="truncate">{caption.join(" · ")}</span>
          <ChevronDown size={12} className="flex-none" />
        </button>
        <button type="button" onClick={() => setOpen(false)} className="h-11 flex-none px-3 font-mono text-xs text-text-secondary">
          Done
        </button>
      </div>
    </form>
  );
}
