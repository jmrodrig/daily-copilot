import { useCallback, useEffect, useId, useState } from "react";

import { Chat, ChevronRight, Doc } from "../components/icons";
import { message } from "../lib/api";
import { useChatHistoryUpdated } from "../lib/chatApi";
import { apiUrl } from "../lib/platform";
import { useSpace } from "../lib/space";
import { fetchTasks, useTaskChanges } from "../lib/tasksApi";
import { statusColor, type TaskItem } from "../lib/types";
import { PillIcon, StatusTag } from "./RefPill";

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
  <div className="flex items-center justify-between pb-1 font-mono text-xs tracking-[0.08em] text-text-muted">
    <span>{label}</span>
    {children && <span className="flex items-center font-sans tracking-normal">{children}</span>}
  </div>
);
const None = () => <p className="text-xs text-text-muted">None</p>;

/**
 * A note's References: a quiet collapsed row ("References · 2 tasks · 1 note · 1 chat") that opens to its linked tasks
 * (read-only), the notes linking to or from it, and its Co-pilot conversations. Collapses again
 * for another note (mount with a `key`). The tasks and the lists load while collapsed, for the summary.
 */
export default function NoteReferences({
  notePath,
  onOpenTask,
  onOpenNote,
  refreshKey = 0,
  onOpenChat,
}: {
  notePath: string;
  onOpenTask: (id: number) => void;
  onOpenNote: (path: string) => void;
  refreshKey?: number;
  /** Open a conversation in the Co-Pilot tab. */
  onOpenChat: (threadId: string) => void;
}) {
  const { space, spaceId } = useSpace();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<LinkedNote[]>([]);
  const [threads, setThreads] = useState<LinkedThread[]>([]);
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
        className="flex min-h-8 w-full items-center gap-1.5 py-1 text-left text-sm text-text-muted active:text-text-primary"
      >
        <ChevronRight size={14} className={`flex-none transition-transform ${open ? "rotate-90" : ""}`} />
        <span className="font-medium">References</span>
        {summary.length > 0 && <span className="min-w-0 truncate font-mono text-xs">· {summary.join(" · ")}</span>}
      </button>

      {open && (
        <div id={panelId} className="mt-1 mb-1 space-y-2.5 overflow-hidden rounded-xl border border-border/80 bg-surface-panel/60 px-2.5 py-2">
          <SubHeader label="TASKS" />
          {error ? (
            <div role="alert" className="flex min-h-8 items-center gap-2 text-sm text-text-secondary">
              <span className="min-w-0 flex-1">Couldn't load linked tasks.</span>
              <button type="button" onClick={load} className="h-8 flex-none px-2 font-medium text-accent">
                Retry
              </button>
            </div>
          ) : !tasks ? null : tasks.length === 0 ? (
            <None />
          ) : (
            <ul className="flex flex-col items-start gap-1.5">
              {tasks.map((t) => (
                <li key={t.id} className="max-w-full">
                  <button type="button" onClick={() => onOpenTask(t.id)} className="reference-pill task max-w-full" title={t.title}>
                    <PillIcon kind="task" color={statusColor(space?.status_colors, t.status)} />
                    <StatusTag status={t.status} />
                    <span className="reference-pill-label">{t.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <SubHeader label="NOTES" />
          {notes.length === 0 ? (
            <None />
          ) : (
            <ul className="space-y-0.5">
              {notes.map((n) => {
                const folder = n.path.split("/").slice(0, -1).join(" / ");
                return (
                  <li key={n.path}>
                    <button type="button" onClick={() => onOpenNote(n.path)} className="flex min-h-8 w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left active:bg-surface-active">
                      <Doc size={15} className="flex-none text-text-muted" />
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

          <SubHeader label="CONVERSATIONS" />
          {threads.length === 0 ? (
            <None />
          ) : (
            <ul className="space-y-0.5">
              {threads.map((t) => {
                const count = t.entries?.length ?? 0;
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => onOpenChat(t.id)}
                      className="flex min-h-8 w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left active:bg-surface-active"
                    >
                      <Chat size={15} className="flex-none text-text-muted" />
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

    </section>
  );
}
