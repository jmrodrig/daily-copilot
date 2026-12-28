import { useEffect, useMemo, useRef, useState } from "react";

import { ChevronDown, Doc, Plus } from "../components/icons";
import { Button } from "../components/ui";
import { message } from "../lib/api";
import { useSpace } from "../lib/space";
import { BOARD_COLUMNS, compareKanbanTasks } from "../lib/tasksApi";
import { STATUS_LABELS, type CustomFieldDef, type Person, type StatusFlow, type TaskItem, type TaskStatus } from "../lib/types";
import { AvatarCluster, DueDate, MiniPill, ProjectTag } from "./bits";
import { fieldPills } from "./TaskListView";

export type ColumnId = TaskStatus | "other";
export type Column = { id: ColumnId; label: string; tasks: TaskItem[] };

/** Columns from the data: Backlog first if any backlog tasks exist, the five board columns, `Other` last if anything else is left (archived) so no task is ever hidden. */
export function boardColumns(tasks: TaskItem[]): Column[] {
  const known = new Set<TaskStatus>(["backlog", ...BOARD_COLUMNS.map((c) => c.status)]);
  const cols: Column[] = [];
  if (tasks.some((t) => t.status === "backlog")) cols.push({ id: "backlog", label: "Backlog", tasks: [] });
  for (const c of BOARD_COLUMNS) cols.push({ id: c.status, label: c.label, tasks: [] });
  const rest = tasks.filter((t) => !known.has(t.status));
  if (rest.length) cols.push({ id: "other", label: "Other", tasks: [] });
  for (const col of cols) {
    col.tasks = (col.id === "other" ? rest : tasks.filter((t) => t.status === col.id)).sort(compareKanbanTasks);
  }
  return cols;
}

/** A status may start a card unless the space's status flow never mentions it. */
export function canCreateIn(flow: StatusFlow | null | undefined, status: TaskStatus): boolean {
  if (!flow || !Object.keys(flow).length) return true;
  return status in flow || Object.values(flow).some((targets) => targets && status in targets);
}

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function Card({ task, people, schema, onOpen, onMove }: { task: TaskItem; people: Person[]; schema: CustomFieldDef[] | undefined; onOpen: () => void; onMove: () => void }) {
  const pills = fieldPills(task, schema);
  const tags = task.tags;
  return (
    <article className="relative rounded-xl border border-border bg-surface-raised" data-testid="kanban-card" data-task-id={task.id}>
      <button type="button" onClick={onOpen} className="chrome flex w-full flex-col gap-1.5 rounded-xl px-3 py-2.5 text-left active:bg-surface-active" aria-label={`Open ${task.title}`}>
        <span className="line-clamp-3 pr-11 text-[15px] font-semibold leading-5 text-text-primary">{task.title}</span>
        {(task.project_code || task.is_milestone || task.status === "blocked") && (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <ProjectTag task={task} />
            {task.is_milestone && <span className="inline-flex h-[22px] items-center gap-1 rounded-full border border-accent px-2 font-mono text-xs text-accent">◆ milestone</span>}
            {task.status === "blocked" && <span className="inline-flex h-[22px] items-center rounded-full border border-danger/60 px-2 font-mono text-xs uppercase text-danger">Blocked</span>}
          </span>
        )}
        {pills.length > 0 && (
          <span className="flex min-w-0 gap-1.5 overflow-hidden [mask-image:linear-gradient(90deg,#000_88%,transparent)]">
            {pills.slice(0, 2).map((p) => (
              <MiniPill key={p.id} color={p.color} bar>
                {p.text}
              </MiniPill>
            ))}
            {pills.length > 2 && <span className="flex-none self-center font-mono text-xs text-text-muted">+{pills.length - 2}</span>}
          </span>
        )}
        {tags.length > 0 && (
          <span className="flex min-w-0 gap-2 overflow-hidden whitespace-nowrap font-mono text-xs text-text-muted">
            {tags.slice(0, 2).map((t) => (
              <span key={t} className="truncate">
                #{t}
              </span>
            ))}
            {tags.length > 2 && <span className="flex-none">+{tags.length - 2}</span>}
          </span>
        )}
        {(task.note_path || task.deadline || task.assignees.length > 0) && (
          <span className="flex items-center gap-2">
            {task.note_path && (
              <span className="inline-flex h-[22px] max-w-[140px] min-w-0 items-center gap-1 rounded-md border border-border-light bg-surface-panel px-1.5 font-mono text-xs text-text-secondary" title={task.note_path}>
                <Doc size={12} className="flex-none" />
                <span className="truncate">{(task.note_path.split("/").pop() ?? "").replace(/\.md$/i, "")}</span>
              </span>
            )}
            <span className="min-w-0 flex-1 truncate">
              <DueDate task={task} />
            </span>
            <AvatarCluster names={task.assignees} people={people} />
          </span>
        )}
      </button>
      <button type="button" aria-label={`Move ${task.title}`} onClick={onMove} className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center">
        <span className="flex h-7 items-center gap-0.5 rounded-lg border border-border-light bg-surface-panel pl-2 pr-1 font-mono text-xs text-text-secondary">
          Move
          <ChevronDown size={14} />
        </span>
      </button>
    </article>
  );
}

/** The adder pinned under the active column: `+ Add card to <Column>…`, then a title field, the inline custom fields and Add. */
function ColumnAdder({ column, defaultProject, onAdd }: { column: Column; defaultProject: string | null; onAdd: (status: TaskStatus, title: string, custom: Record<string, string | number | boolean>) => Promise<void> }) {
  const { space } = useSpace();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [custom, setCustom] = useState<Record<string, string | number | boolean>>({});
  const input = useRef<HTMLInputElement>(null);
  const inline = (space?.custom_fields_schema ?? []).filter((f) => f.show_inline);
  const status = column.id === "other" ? null : (column.id as TaskStatus);

  useEffect(() => {
    setOpen(false);
    setMore(false);
  }, [column.id]);

  if (!status || !canCreateIn(space?.status_flow, status)) {
    return (
      <div className="flex min-h-[52px] flex-none items-center border-t border-border bg-surface-panel px-4 text-sm text-text-muted" data-testid="column-adder-disabled">
        {status ? `Cards can't start in ${column.label} in this space's status flow.` : "Cards can't be added to Other. Pick a column."}
      </div>
    );
  }
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="flex h-[52px] w-full flex-none items-center gap-2 border-t border-border bg-surface-panel px-4 text-left text-[15px] text-text-secondary">
        <Plus size={18} className="text-accent" />
        <span className="truncate">Add card to {column.label}…</span>
      </button>
    );
  const submit = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onAdd(status, title.trim(), custom);
      setTitle("");
      setCustom({});
      input.current?.focus();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="flex-none border-t border-border bg-surface-panel px-3 pb-2 pt-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="flex items-center gap-2">
        <input ref={input} autoFocus aria-label={`New card in ${column.label}`} value={title} placeholder="Card title" enterKeyHint="done" onChange={(e) => setTitle(e.target.value)} className="h-12 min-w-0 flex-1 rounded-xl border border-border-light bg-background px-3 text-text-primary" />
        <Button type="submit" busy={busy} disabled={!title.trim()} className="!h-12 flex-none !px-5">
          Add
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="mt-1 flex min-h-11 items-center gap-2 font-mono text-xs text-text-muted">
        <span className="min-w-0 flex-1 truncate">
          {defaultProject ?? "No project"} · {STATUS_LABELS[status]}
        </span>
        {inline.length > 0 && (
          <button type="button" aria-expanded={more} onClick={() => setMore((m) => !m)} className="h-11 flex-none px-2 text-accent">
            {more ? "Less" : "More"}
          </button>
        )}
        <button type="button" onClick={() => setOpen(false)} className="h-11 flex-none px-2 text-text-secondary">
          Done
        </button>
      </div>
      {more && (
        <div className="grid grid-cols-2 gap-2 pb-1">
          {inline.map((f) => (
            <label key={f.id} className="min-w-0 text-xs text-text-muted">
              {f.name}
              {f.type === "dropdown" ? (
                <select value={String(custom[f.id] ?? "")} onChange={(e) => setCustom((c) => ({ ...c, [f.id]: e.target.value }))} className="mt-1 h-11 w-full rounded-lg border border-border-light bg-background px-2 text-[16px] text-text-primary">
                  <option value="">—</option>
                  {(f.options ?? []).map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={f.type === "date" ? "date" : "text"}
                  inputMode={f.type === "number" ? "decimal" : undefined}
                  value={String(custom[f.id] ?? "")}
                  onChange={(e) => setCustom((c) => ({ ...c, [f.id]: f.type === "number" && e.target.value !== "" && !isNaN(Number(e.target.value)) ? Number(e.target.value) : e.target.value }))}
                  className="mt-1 h-11 w-full rounded-lg border border-border-light bg-background px-2 text-text-primary"
                />
              )}
            </label>
          ))}
        </div>
      )}
    </form>
  );
}

export default function TaskKanbanView({
  tasks,
  people,
  initialColumn,
  onColumnChange,
  onOpen,
  onMove,
  onAdd,
  defaultProject,
  scrollTo,
}: {
  tasks: TaskItem[];
  people: Person[];
  initialColumn?: ColumnId;
  onColumnChange?: (id: ColumnId) => void;
  onOpen: (id: number) => void;
  onMove: (task: TaskItem) => void;
  onAdd: (status: TaskStatus, title: string, custom: Record<string, string | number | boolean>) => Promise<void>;
  defaultProject: string | null;
  /** Ask the board to show a column (the toast's View). */
  scrollTo: { id: ColumnId; n: number } | null;
}) {
  const { space } = useSpace();
  const columns = useMemo(() => boardColumns(tasks), [tasks]);
  const [activeId, setActiveId] = useState<ColumnId>(initialColumn ?? "todo");
  const index = Math.max(0, columns.findIndex((c) => c.id === activeId));
  const active = columns[index];
  const pager = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const settle = useRef<ReturnType<typeof setTimeout>>();
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({});

  const goTo = (i: number, smooth = true) => {
    const el = pager.current;
    if (!el) return;
    const left = i * el.clientWidth;
    el.scrollTo({ left, behavior: smooth && !reducedMotion() ? "smooth" : "auto" });
    setActiveId(columns[i].id);
    onColumnChange?.(columns[i].id);
  };

  // The strip follows the active column.
  useEffect(() => {
    const t = tabs.current[activeId];
    const s = strip.current;
    if (!t || !s) return;
    s.scrollTo({ left: Math.max(0, t.offsetLeft - (s.clientWidth - t.offsetWidth) / 2), behavior: reducedMotion() ? "auto" : "smooth" });
  }, [activeId, columns.length]);

  // Columns appearing or going (Backlog, Other) shift positions: keep the pager on the active one.
  useEffect(() => {
    const el = pager.current;
    if (el && el.clientWidth) el.scrollLeft = index * el.clientWidth;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns.length]);

  // The tab was hidden (zero width) and is back: put the pager where it was.
  useEffect(() => {
    const el = pager.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w && w !== width) el.scrollLeft = indexRef.current * w;
      width = w;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const indexRef = useRef(index);
  indexRef.current = index;

  useEffect(() => {
    if (scrollTo) {
      const i = columns.findIndex((c) => c.id === scrollTo.id);
      if (i >= 0) goTo(i);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollTo?.n]);

  const onScroll = () => {
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      const el = pager.current;
      if (!el || !el.clientWidth) return;
      const i = Math.min(columns.length - 1, Math.max(0, Math.round(el.scrollLeft / el.clientWidth)));
      if (columns[i] && columns[i].id !== activeId) {
        setActiveId(columns[i].id);
        onColumnChange?.(columns[i].id);
      }
    }, 90);
  };
  useEffect(() => () => clearTimeout(settle.current), []);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="kanban">
      <div ref={strip} role="tablist" aria-label="Board columns" className="no-scrollbar flex h-11 flex-none snap-x overflow-x-auto border-b border-border bg-surface-panel" style={{ touchAction: "pan-x" }}>
        {columns.map((c, i) => {
          const on = i === index;
          return (
            <button
              key={c.id}
              ref={(el) => (tabs.current[c.id] = el)}
              type="button"
              role="tab"
              id={`tab-${c.id}`}
              aria-selected={on}
              aria-controls={`col-${c.id}`}
              onClick={() => goTo(i)}
              className={`relative flex h-11 flex-none snap-start items-center gap-2 whitespace-nowrap px-4 text-sm font-medium ${on ? "text-accent" : "text-text-secondary"}`}
            >
              {c.label}
              <span className={`font-mono text-xs ${on ? "text-accent" : "text-text-muted"}`}>{c.tasks.length}</span>
              {on && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-t-sm bg-accent" />}
            </button>
          );
        })}
      </div>
      <div ref={pager} onScroll={onScroll} className="no-scrollbar flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden" style={{ touchAction: "pan-x pan-y", overscrollBehaviorX: "contain" }} data-testid="board-pager">
        {columns.map((c, i) => (
          <section key={c.id} id={`col-${c.id}`} role="tabpanel" aria-labelledby={`tab-${c.id}`} aria-hidden={i !== index} className="scroll-y h-full w-full flex-none snap-start snap-always px-4 pb-4 pt-3" data-testid={`column-${c.id}`}>
            {Math.abs(i - index) <= 1 ? (
              c.tasks.length ? (
                <div className="flex flex-col gap-3">
                  {c.tasks.map((t) => (
                    <Card key={t.id} task={t} people={people} schema={space?.custom_fields_schema} onOpen={() => onOpen(t.id)} onMove={() => onMove(t)} />
                  ))}
                </div>
              ) : (
                <p className="px-2 pt-10 text-center text-sm text-text-muted">No cards</p>
              )
            ) : null}
          </section>
        ))}
      </div>
      {active && <ColumnAdder column={active} defaultProject={defaultProject} onAdd={onAdd} />}
    </div>
  );
}
