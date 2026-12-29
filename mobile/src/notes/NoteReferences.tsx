import { useCallback, useEffect, useId, useState } from "react";

import { Chat, ChevronRight, Doc, Plus } from "../components/icons";
import { useToast } from "../components/ui";
import { message } from "../lib/api";
import { useChatHistoryUpdated } from "../lib/chatApi";
import { apiUrl } from "../lib/platform";
import { useSpace } from "../lib/space";
import { createTask, fetchTasks, patchTask, useTaskChanges } from "../lib/tasksApi";
import type { TaskItem } from "../lib/types";
import { DueDate, StatusChip } from "../tasks/bits";
import { TaskPickerSheet } from "../tasks/TaskPicker";
import NoteTaskCreate from "./NoteTaskCreate";

type LinkedNote = { path: string; title: string; direction: "incoming" | "outgoing" | "both" };
type LinkedThread = { id: string; title: string; updatedAt: number; entries?: unknown[] };

const DIRECTION_LABEL: Record<LinkedNote["direction"], string> = { incoming: "mentions this", outgoing: "linked", both: "mutual" };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function ago(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  if (minutes < 2880) return "yesterday";
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** A plain fetch: a quiet side list must not trip the app's offline state when it fails. Null on any failure. */
async function quietJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(apiUrl(path));
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

const SubHeader = ({ label, children }: { label: string; children?: React.ReactNode }) => (
  <div className="flex min-h-9 items-center justify-between px-3 pt-1 font-mono text-xs tracking-[0.08em] text-text-muted">
    <span>{label}</span>
    {children && <span className="flex items-center font-sans tracking-normal">{children}</span>}
  </div>
);
const None = () => <p className="px-3 pb-2.5 text-sm text-text-muted">None</p>;
const linkBtn = "flex h-11 items-center gap-1 px-2 text-sm font-medium text-accent active:bg-surface-active";

/**
 * A note's References: a quiet collapsed row ("References · 2 tasks · 1 note · 1 chat") that opens to its linked tasks
 * (link an existing one or create one), the notes linking to or from it, and its Co-pilot conversations. Collapses again
 * for another note (mount with a `key`). The tasks and the lists load while collapsed, for the summary.
 */
export default function NoteReferences({
  notePath,
  onOpenTask,
  onOpenNote,
  refreshKey = 0,
  onChanged,
  onOpenChat,
  onNewChat,
}: {
  notePath: string;
  onOpenTask: (id: number) => void;
  onOpenNote: (path: string) => void;
  refreshKey?: number;
  onChanged?: () => void;
  /** Open a conversation in the Co-Pilot tab. */
  onOpenChat: (threadId: string) => void;
  /** Start a new Co-Pilot conversation linked to this note. */
  onNewChat: (notePath: string) => void;
}) {
  const { spaceId } = useSpace();
  const toast = useToast();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<LinkedNote[]>([]);
  const [threads, setThreads] = useState<LinkedThread[]>([]);
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [chatNonce, setChatNonce] = useState(0);
  // A conversation linked, renamed or saved in Co-Pilot shows here without reopening the note.
  useChatHistoryUpdated(() => setChatNonce((n) => n + 1));

  const load = useCallback(() => {
    setError(null);
    fetchTasks(`space_id=${spaceId}&note_path=${encodeURIComponent(notePath)}&include_archived=false`)
      .then(setTasks)
      .catch((err) => setError(message(err)));
  }, [spaceId, notePath]);
  useEffect(load, [load, refreshKey, nonce]);

  useEffect(() => {
    let live = true;
    const q = `space_id=${spaceId}&path=${encodeURIComponent(notePath)}`;
    void quietJson<{ linked_notes: LinkedNote[] }>(`/api/notes/references?${q}`).then((d) => {
      if (live && d) setNotes(d.linked_notes ?? []);
    });
    return () => {
      live = false;
    };
  }, [spaceId, notePath, refreshKey]);
  useEffect(() => {
    let live = true;
    const q = `space_id=${spaceId}&note_path=${encodeURIComponent(notePath)}`;
    void quietJson<{ threads: LinkedThread[] }>(`/api/chat/history?${q}`).then((d) => {
      if (live && d) setThreads([...(d.threads ?? [])].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)));
    });
    return () => {
      live = false;
    };
  }, [spaceId, notePath, chatNonce]);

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

  const summary = [
    tasks && tasks.length > 0 && plural(tasks.length, "task", "tasks"),
    notes.length > 0 && plural(notes.length, "note", "notes"),
    threads.length > 0 && plural(threads.length, "chat", "chats"),
  ].filter(Boolean) as string[];

  return (
    <section aria-label="References">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        data-testid="references-toggle"
        className="-my-1 flex min-h-11 w-full items-center gap-2 text-left text-sm text-text-muted active:text-text-primary"
      >
        <ChevronRight size={14} className={`flex-none transition-transform ${open ? "rotate-90" : ""}`} />
        <span className="font-medium">References</span>
        {summary.length > 0 && <span className="min-w-0 truncate font-mono text-xs">· {summary.join(" · ")}</span>}
      </button>

      {open && (
        <div id={panelId} className="mb-1 overflow-hidden rounded-xl border border-border/80 bg-surface-panel/60 pb-1">
          <SubHeader label="TASKS">
            <button type="button" onClick={() => setPicking(true)} className={linkBtn}>
              <Plus size={14} />
              Link
            </button>
            <button type="button" onClick={() => setCreating(true)} className={linkBtn}>
              <Plus size={14} />
              New
            </button>
          </SubHeader>
          {error ? (
            <div role="alert" className="flex min-h-11 items-center gap-3 px-3 text-sm text-text-secondary">
              <span className="min-w-0 flex-1">Couldn't load linked tasks.</span>
              <button type="button" onClick={load} className="h-11 flex-none px-2 font-medium text-accent">
                Retry
              </button>
            </div>
          ) : !tasks ? null : tasks.length === 0 ? (
            <None />
          ) : (
            <ul>
              {tasks.map((t) => (
                <li key={t.id} className="border-t border-border/60 first:border-t-0">
                  <button type="button" onClick={() => onOpenTask(t.id)} className="flex min-h-11 w-full flex-col gap-1 px-3 py-2 text-left active:bg-surface-active">
                    <span className="text-sm text-text-primary">{t.title}</span>
                    <span className="flex items-center gap-2">
                      <StatusChip task={t} />
                      <DueDate task={t} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <SubHeader label="NOTES" />
          {notes.length === 0 ? (
            <None />
          ) : (
            <ul>
              {notes.map((n) => {
                const folder = n.path.split("/").slice(0, -1).join(" / ");
                return (
                  <li key={n.path} className="border-t border-border/60 first:border-t-0">
                    <button type="button" onClick={() => onOpenNote(n.path)} className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left active:bg-surface-active">
                      <Doc size={16} className="flex-none text-text-muted" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-text-primary">{n.title}</span>
                        {folder && <span className="block truncate font-mono text-xs text-text-muted">{folder}</span>}
                      </span>
                      <span className="flex-none font-mono text-xs text-text-muted">{DIRECTION_LABEL[n.direction]}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <SubHeader label="CONVERSATIONS">
            <button type="button" onClick={() => onNewChat(notePath)} className={linkBtn}>
              <Plus size={14} />
              New
            </button>
          </SubHeader>
          {threads.length === 0 ? (
            <None />
          ) : (
            <ul>
              {threads.map((t) => {
                const count = t.entries?.length ?? 0;
                return (
                  <li key={t.id} className="border-t border-border/60 first:border-t-0">
                    <button
                      type="button"
                      onClick={() => onOpenChat(t.id)}
                      className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left active:bg-surface-active"
                    >
                      <Chat size={16} className="flex-none text-text-muted" />
                      <span className="min-w-0 flex-1 truncate text-sm text-text-primary">{t.title || "New chat"}</span>
                      <span className="flex-none font-mono text-xs text-text-muted">
                        {count} msg{count === 1 ? "" : "s"} · {ago(t.updatedAt)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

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
          exclude={(tasks ?? []).map((t) => t.id)}
          onPick={(t) => void link(() => patchTask(t.id, { note_path: notePath }), `Linked “${t.title}”`)}
          onCreate={(title) => void link(() => createTask({ space_id: spaceId, title, status: "todo", note_path: notePath }), `Created “${title}”`)}
          onClose={() => setPicking(false)}
        />
      )}
    </section>
  );
}
