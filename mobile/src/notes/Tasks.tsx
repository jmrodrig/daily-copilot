import { useCallback, useEffect, useState } from "react";

import { Plus } from "../components/icons";
import { useToast } from "../components/ui";
import { message } from "../lib/api";
import { useSpace } from "../lib/space";
import { createTask, fetchTasks, patchTask, useTaskChanges } from "../lib/tasksApi";
import type { TaskItem } from "../lib/types";
import { DueDate, StatusChip } from "../tasks/bits";
import { TaskPickerSheet } from "../tasks/TaskPicker";
import NoteTaskCreate from "./NoteTaskCreate";

/**
 * Tasks linked to a note (`GET /api/tasks?note_path=`), as 44px rows, then a `+ Link task` row that links an existing task
 * or creates a new one for this note. A failed load shows an inline retry. The card shows even with no task, so the first can be linked.
 */
export function LinkedTasks({ notePath, onOpen, compact = false, refreshKey = 0, onChanged }: { notePath: string; onOpen: (id: number) => void; compact?: boolean; refreshKey?: number; onChanged?: () => void }) {
  const { spaceId } = useSpace();
  const toast = useToast();
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [nonce, setNonce] = useState(0);
  const load = useCallback(() => {
    setError(null);
    fetchTasks(`space_id=${spaceId}&note_path=${encodeURIComponent(notePath)}&include_archived=false`)
      .then(setTasks)
      .catch((err) => setError(message(err)));
  }, [spaceId, notePath]);
  useEffect(load, [load, refreshKey, nonce]);
  // A task edited in its sheet keeps its row here fresh (a note link changed there moves it out).
  useTaskChanges((c) => {
    if (c.deleted) setTasks((l) => l && l.filter((t) => t.id !== c.id));
    else if (c.task) {
      const note = c.task.note_path;
      setTasks((l) => (l ? (note === notePath ? l.map((t) => (t.id === c.id ? { ...t, ...c.task! } : t)) : l.filter((t) => t.id !== c.id)) : l));
      if (note === notePath) setNonce((n) => n + 1);
    }
  });

  const link = async (run: () => Promise<unknown>, done: string) => {
    try {
      await run();
      toast(done);
      setNonce((n) => n + 1);
      onChanged?.();
    } catch (err) {
      toast(message(err), "error");
    }
  };

  if (error)
    return (
      <div role="alert" className="flex min-h-11 items-center gap-3 rounded-xl border border-border bg-surface-raised px-3 text-sm text-text-secondary">
        <span className="min-w-0 flex-1">Couldn't load linked tasks.</span>
        <button type="button" onClick={load} className="h-11 flex-none px-2 font-medium text-accent">
          Retry
        </button>
      </div>
    );
  if (!tasks) return null;
  return (
    <section aria-label="Linked tasks" className="overflow-hidden rounded-xl border border-border bg-surface-raised">
      <h2 className="px-3 pb-1.5 pt-2 font-mono text-xs tracking-[0.08em] text-text-muted">LINKED TASKS · {tasks.length}</h2>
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
      <div className="flex border-t border-border">
        <button type="button" onClick={() => setPicking(true)} className="flex h-11 min-w-0 flex-1 items-center gap-2 px-3 text-left text-sm font-medium text-accent active:bg-surface-active">
          <Plus size={16} />
          Link task
        </button>
        <button type="button" onClick={() => setCreating(true)} className="flex h-11 min-w-0 flex-1 items-center gap-2 border-l border-border px-3 text-left text-sm font-medium text-accent active:bg-surface-active">
          <Plus size={16} />
          New task
        </button>
      </div>
      {creating && (
        <NoteTaskCreate
          notePath={notePath}
          onCreated={() => {
            setCreating(false);
            setNonce((n) => n + 1);
            onChanged?.();
          }}
          onClose={() => setCreating(false)}
        />
      )}
      {picking && (
        <TaskPickerSheet
          title="Link a task"
          exclude={tasks.map((t) => t.id)}
          onPick={(t) => void link(() => patchTask(t.id, { note_path: notePath }), `Linked “${t.title}”`)}
          onCreate={(title) => void link(() => createTask({ space_id: spaceId, title, status: "todo", note_path: notePath }), `Created “${title}”`)}
          onClose={() => setPicking(false)}
        />
      )}
    </section>
  );
}
