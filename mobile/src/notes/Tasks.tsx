import { useCallback, useEffect, useState } from "react";

import Sheet from "../components/Sheet";
import { getJson, message } from "../lib/api";
import { useSpace } from "../lib/space";
import { PRIORITY_LABELS, STATUS_LABELS, statusColor, taskAssignees, type TaskItem } from "../lib/types";
import NoteMarkdown from "./NoteMarkdown";
import { projectColor, tint } from "../components/ui";
import { Spinner } from "../components/ui";

const todayIso = () => new Date().toISOString().slice(0, 10);

/** `due 12 Mar`-style short date, mono, amber when overdue and not done. */
export function DueDate({ task }: { task: Pick<TaskItem, "deadline" | "status"> }) {
  if (!task.deadline) return null;
  const overdue = task.deadline < todayIso() && task.status !== "done" && task.status !== "archived";
  return (
    <span className={`flex-none font-mono text-xs ${overdue ? "text-accent" : "text-text-muted"}`} title={overdue ? "Overdue" : "Due"}>
      {overdue ? "overdue " : ""}
      {task.deadline}
    </span>
  );
}

export function StatusChip({ task }: { task: Pick<TaskItem, "status"> }) {
  const { space } = useSpace();
  const color = statusColor(space?.status_colors, task.status);
  return (
    <span className="inline-flex h-[22px] flex-none items-center gap-1.5 rounded-full border px-2 font-mono text-xs uppercase" style={{ color, borderColor: color, background: tint(color, 0.12) }}>
      {STATUS_LABELS[task.status]}
    </span>
  );
}

/** Tasks linked to a note (`GET /api/tasks?note_path=`), as 44px rows; a failed load shows an inline retry. */
export function LinkedTasks({ notePath, onOpen, compact = false, refreshKey = 0 }: { notePath: string; onOpen: (id: number) => void; compact?: boolean; refreshKey?: number }) {
  const { spaceId } = useSpace();
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    getJson<TaskItem[]>(`/api/tasks?space_id=${spaceId}&note_path=${encodeURIComponent(notePath)}`)
      .then(setTasks)
      .catch((err) => setError(message(err)));
  }, [spaceId, notePath]);
  useEffect(load, [load, refreshKey]);

  if (error)
    return (
      <div role="alert" className="flex min-h-11 items-center gap-3 rounded-xl border border-border bg-surface-raised px-3 text-sm text-text-secondary">
        <span className="min-w-0 flex-1">Couldn't load linked tasks.</span>
        <button type="button" onClick={load} className="h-11 flex-none px-2 font-medium text-accent">
          Retry
        </button>
      </div>
    );
  if (!tasks || !tasks.length) return null;
  return (
    <section aria-label="Linked tasks" className="overflow-hidden rounded-xl border border-border bg-surface-raised">
      <h2 className="px-3 pt-2 font-mono text-xs tracking-[0.08em] text-text-muted">
        LINKED TASKS · {tasks.length}
      </h2>
      <ul>
        {tasks.map((t) => (
          <li key={t.id} className={compact ? "" : "border-t border-border first:border-t-0"}>
            <button type="button" onClick={() => onOpen(t.id)} className="flex min-h-11 w-full flex-col gap-1 px-3 py-2 text-left active:bg-surface-active">
              <span className="text-sm text-text-primary">{t.title}</span>
              <span className="flex items-center gap-2">
                <StatusChip task={t} />
                <DueDate task={t} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A task, read-only: nothing here can be edited until the Tasks tab arrives. */
export function TaskPreviewSheet({ taskId, onClose }: { taskId: number; onClose: () => void }) {
  const { space, projects } = useSpace();
  const [task, setTask] = useState<TaskItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    getJson<TaskItem>(`/api/tasks/${taskId}`)
      .then(setTask)
      .catch((err) => setError(message(err)));
  }, [taskId]);
  useEffect(load, [load]);
  void space;

  const project = task?.project_code ?? null;
  const people = task ? taskAssignees(task) : [];
  const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div className="flex min-h-11 items-center gap-3 border-t border-border px-4">
      <dt className="w-24 flex-none font-mono text-xs uppercase text-text-muted">{label}</dt>
      <dd className="min-w-0 flex-1 truncate text-[16px] text-text-primary">{children}</dd>
    </div>
  );

  return (
    <Sheet label="Task preview" onClose={onClose} header={<div className="px-4 pb-3 pt-3"><div className="font-mono text-xs tracking-[0.08em] text-text-muted">TASK #{taskId}</div></div>}
      footer={<p className="pb-1 text-center text-sm text-text-muted">Editing arrives with the Tasks tab</p>}>
      {error && (
        <div role="alert" className="px-4 pb-4">
          <p className="text-text-primary">Couldn't load this task</p>
          <p className="font-mono text-xs text-text-muted">{error}</p>
          <button type="button" className="mt-3 h-11 rounded-xl border border-border-light px-4 text-sm font-medium" onClick={load}>
            Try again
          </button>
        </div>
      )}
      {!task && !error && (
        <div className="flex justify-center p-8 text-text-muted">
          <Spinner size={22} />
        </div>
      )}
      {task && (
        <div>
          <div className="px-4 pb-3">
            <h2 className="text-[20px] font-semibold leading-[26px] text-text-primary">{task.title}</h2>
            <div className="mt-2">
              <StatusChip task={task} />
            </div>
          </div>
          <dl>
            <Row label="Due">{task.deadline ? <span className="font-mono">{task.deadline}</span> : <span className="text-text-muted">No due date</span>}</Row>
            <Row label="Priority">{PRIORITY_LABELS[task.priority]}</Row>
            <Row label="Assignee">{people.length ? people.join(", ") : <span className="text-text-muted">Unassigned</span>}</Row>
            <Row label="Project">
              {project ? (
                <span className="inline-flex items-center gap-2">
                  <span className="block h-2 w-2 rounded-full" style={{ background: task.project_color ?? projectColor(project, projects) }} />
                  <span className="font-mono">{project}</span>
                </span>
              ) : (
                <span className="text-text-muted">None</span>
              )}
            </Row>
          </dl>
          {task.description?.trim() && (
            <div className="border-t border-border px-4 py-3">
              <div className="!text-[14px] !leading-[22px]">
                <NoteMarkdown content={task.description} handlers={{ onOpenTask: () => {}, onOpenNote: () => {}, onOpenImage: () => {} }} />
              </div>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
