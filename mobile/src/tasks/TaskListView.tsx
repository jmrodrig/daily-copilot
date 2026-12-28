import { Check, Doc, Tasks as TasksIcon } from "../components/icons";
import { useLongPress } from "../components/ui";
import { useSpace } from "../lib/space";
import { fieldText } from "../lib/tasksApi";
import type { CustomFieldDef, Person, TaskItem } from "../lib/types";
import { AvatarCluster, DueDate, MiniPill, ProjectTag, StatusChip } from "./bits";

/** The custom-field pills of a task (name: value), a dropdown's option colour as a left bar. */
export function fieldPills(task: TaskItem, schema: CustomFieldDef[] | undefined) {
  const out: { id: string; text: string; color?: string }[] = [];
  for (const f of schema ?? []) {
    const v = task.custom_fields[f.id];
    if (v === undefined || v === null || v === "" || v === false) continue;
    out.push({ id: f.id, text: f.type === "checkbox" ? f.name : `${f.name}: ${fieldText(v)}`, color: f.type === "dropdown" ? f.colors?.[String(v)] : undefined });
  }
  return out;
}

function Row({
  task,
  people,
  selecting,
  selected,
  onToggle,
  onEnterSelect,
  onOpen,
}: {
  task: TaskItem;
  people: Person[];
  selecting: boolean;
  selected: boolean;
  onToggle: () => void;
  onEnterSelect: () => void;
  onOpen: () => void;
}) {
  const { space } = useSpace();
  const long = useLongPress(onEnterSelect);
  const pills = fieldPills(task, space?.custom_fields_schema);
  const hasExtra = task.tags.length > 0 || pills.length > 0;
  return (
    <li className={`flex min-h-16 items-stretch border-b border-border ${selected ? "bg-accent/[0.07]" : ""}`} data-testid="task-row" data-task-id={task.id}>
      <button type="button" role="checkbox" aria-checked={selected} aria-label={`Select ${task.title}`} onClick={onToggle} className="flex w-11 flex-none items-center justify-center self-stretch">
        <span className={`flex h-[22px] w-[22px] items-center justify-center rounded-md border ${selected ? "border-accent bg-accent text-text-onAccent" : "border-border-strong"}`}>{selected && <Check size={14} />}</span>
      </button>
      <button type="button" {...long} onClick={long.guard(selecting ? onToggle : onOpen)} className="chrome flex min-w-0 flex-1 flex-col justify-center gap-1 py-2 pr-4 text-left active:bg-surface-active">
        <span className="flex items-start gap-2">
          <span className="line-clamp-2 min-w-0 flex-1 text-[15px] font-medium leading-5 text-text-primary">{task.title}</span>
          {task.note_path && <Doc size={16} className="mt-0.5 flex-none text-text-muted" aria-label="Linked to a note" aria-hidden={false} role="img" />}
        </span>
        <span className="flex items-center gap-2">
          <ProjectTag task={task} />
          <StatusChip task={task} />
          <span className="min-w-0 flex-1 truncate">
            <DueDate task={task} />
          </span>
          <AvatarCluster names={task.assignees} people={people} />
        </span>
        {hasExtra && (
          <span className="flex min-w-0 gap-1.5 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(90deg,#000_88%,transparent)]" data-testid="row-extra">
            {task.tags.map((t) => (
              <span key={t} className="flex-none font-mono text-xs text-text-muted">
                #{t}
              </span>
            ))}
            {pills.map((p) => (
              <MiniPill key={p.id} color={p.color} bar>
                {p.text}
              </MiniPill>
            ))}
          </span>
        )}
      </button>
    </li>
  );
}

export function ListSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading tasks" data-testid="list-skeleton">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="flex h-16 items-center gap-3 border-b border-border px-3">
          <div className="h-[22px] w-[22px] animate-shimmer rounded-md bg-surface-active" />
          <div className="flex-1 space-y-2">
            <div className="h-4 animate-shimmer rounded bg-surface-active" style={{ width: `${60 + ((i * 13) % 30)}%` }} />
            <div className="h-3 w-1/2 animate-shimmer rounded bg-surface-active" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ filtered, onClear, text }: { filtered: boolean; onClear: () => void; text?: string }) {
  return (
    <div className="flex flex-col items-center px-8 pt-16 text-center" data-testid="empty-state">
      <TasksIcon size={48} strokeWidth={1.2} className="text-text-muted" />
      <p className="mt-4 text-[16px] text-text-primary">{filtered ? "No tasks match" : (text ?? "No tasks yet")}</p>
      <p className="mt-1 text-sm text-text-muted">{filtered ? "Try changing or clearing the filters." : "Add one below to get started."}</p>
      {filtered && (
        <button type="button" onClick={onClear} className="mt-4 h-11 rounded-xl border border-border-light px-5 text-sm font-medium text-text-primary">
          Clear filters
        </button>
      )}
    </div>
  );
}

export function ErrorState({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="p-4">
      <div role="alert" className="rounded-xl border border-border-light bg-surface-raised p-4" data-testid="error-state">
        <p className="text-[16px] text-text-primary">Couldn't load tasks</p>
        <p className="mt-1 break-words font-mono text-xs text-text-muted">{text}</p>
        <button type="button" onClick={onRetry} className="mt-3 h-11 rounded-xl border border-border-light px-4 text-sm font-medium">
          Retry
        </button>
      </div>
    </div>
  );
}

export default function TaskListView({
  tasks,
  people,
  selecting,
  selection,
  onToggle,
  onEnterSelect,
  onOpen,
}: {
  tasks: TaskItem[];
  people: Person[];
  selecting: boolean;
  selection: Set<number>;
  onToggle: (id: number) => void;
  onEnterSelect: (id: number) => void;
  onOpen: (id: number) => void;
}) {
  return (
    <ul aria-label="Tasks" data-testid="task-list">
      {tasks.map((t) => (
        <Row key={t.id} task={t} people={people} selecting={selecting} selected={selection.has(t.id)} onToggle={() => onToggle(t.id)} onEnterSelect={() => onEnterSelect(t.id)} onOpen={() => onOpen(t.id)} />
      ))}
    </ul>
  );
}
