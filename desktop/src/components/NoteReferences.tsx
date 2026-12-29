import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { getJson } from "../lib/api";
import {
  CHAT_HISTORY_UPDATED,
  openChatThread,
  setChatThreadLink,
  startLinkedChat,
  useChatEvent,
} from "../lib/chat";
import { notePath } from "../lib/space";
import { isOverdue, STATUS_LABELS, useTaskPanel, type TaskItem } from "../lib/tasks";
import Popover from "./Popover";
import { formatDay, NEUTRAL_TAG, ProjectTag, Tag } from "./TriageBoard";

/** A note linked to or from this one (GET /api/notes/references). */
type LinkedNote = { path: string; title: string; state?: string; direction: "incoming" | "outgoing" | "both" };

/** A saved conversation as the note page lists it (see ChatThread in CopilotChat). */
type LinkedThread = { id: string; title: string; updatedAt: number; entries?: unknown[]; linkedNotes?: string[] };

const DIRECTION_LABEL: Record<LinkedNote["direction"], string> = { incoming: "mentions this", outgoing: "linked", both: "mutual" };

/** When a conversation was last active, e.g. "5m ago", "Yesterday" or "Mar 4". */
function chatTime(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(Date.now()) - day(time)) / 86_400_000);
  if (days === 0) return `${Math.floor(minutes / 60)}h ago`;
  if (days === 1) return "Yesterday";
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function SectionHeader({ label, children }: { label: string; children?: React.ReactNode }) {
  return (
    <h3 className="flex min-h-7 items-center justify-between px-3 pt-1.5 font-mono text-[11px] tracking-[0.08em] text-text-muted">
      <span>{label}</span>
      {children && <span className="flex items-center gap-3 font-sans text-xs tracking-normal">{children}</span>}
    </h3>
  );
}

const None = () => <p className="px-3 pb-2 pt-0.5 text-xs text-text-muted">None</p>;

/**
 * The note's References: a quiet, collapsed-by-default disclosure row (with a summary of what's inside) that opens to its
 * linked tasks, the notes it links to or is linked from, and the Co-pilot conversations linked to it. Mount it with a
 * `key` of the note so it collapses again for another note. `refreshToken` changes whenever the note is loaded or saved.
 */
export default function NoteReferences({
  spaceId,
  path,
  tasks,
  refreshToken,
}: {
  spaceId: number;
  path: string;
  tasks: TaskItem[];
  refreshToken: unknown;
}) {
  const { taskId, openTask } = useTaskPanel();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const [notes, setNotes] = useState<LinkedNote[]>([]);
  const [threads, setThreads] = useState<LinkedThread[]>([]);
  const [picker, setPicker] = useState(false);
  const [all, setAll] = useState<LinkedThread[] | null>(null);
  const pickerRef = useRef<HTMLButtonElement>(null);

  const loadNotes = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const query = new URLSearchParams({ space_id: String(spaceId), path });
        const data = await getJson<{ linked_notes: LinkedNote[] }>(`/api/notes/references?${query}`, signal);
        setNotes(data.linked_notes ?? []);
      } catch {
        // ignore: the list stays as it was
      }
    },
    [spaceId, path],
  );
  useEffect(() => {
    const controller = new AbortController();
    void loadNotes(controller.signal);
    return () => controller.abort();
  }, [loadNotes, refreshToken]);

  const loadThreads = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const query = new URLSearchParams({ space_id: String(spaceId), note_path: path });
        const data = await getJson<{ threads: LinkedThread[] }>(`/api/chat/history?${query}`, signal);
        setThreads([...(data.threads ?? [])].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)));
      } catch {
        // ignore: the list stays as it was
      }
    },
    [spaceId, path],
  );
  useEffect(() => {
    setThreads([]);
    setPicker(false);
    const controller = new AbortController();
    void loadThreads(controller.signal);
    return () => controller.abort();
  }, [loadThreads]);
  useChatEvent<{ spaceId: number }>(CHAT_HISTORY_UPDATED, (detail) => {
    if (detail.spaceId === spaceId) void loadThreads();
  });

  async function openPicker() {
    setPicker((v) => !v);
    setAll(null);
    try {
      const data = await getJson<{ threads: LinkedThread[] }>(`/api/chat/history?space_id=${spaceId}`);
      setAll([...(data.threads ?? [])].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)));
    } catch {
      setAll([]);
    }
  }

  const linkedIds = new Set(threads.map((t) => t.id));
  const unlinked = (all ?? []).filter((t) => !linkedIds.has(t.id));

  const summary = [
    tasks.length > 0 && plural(tasks.length, "task", "tasks"),
    notes.length > 0 && plural(notes.length, "note", "notes"),
    threads.length > 0 && plural(threads.length, "chat", "chats"),
  ].filter(Boolean) as string[];

  return (
    <section aria-label="References" className="print:hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        className="-ml-1 inline-flex h-7 items-center gap-1.5 rounded px-1 text-xs text-text-muted transition-colors hover:text-text-primary focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
      >
        <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" fill="currentColor" className={`transition-transform ${open ? "rotate-90" : ""}`}>
          <path d="M3 1.5l4 3.5-4 3.5z" />
        </svg>
        <span className="font-medium">References</span>
        {summary.length > 0 && <span className="font-mono">· {summary.join(" · ")}</span>}
      </button>

      {open && (
        <div id={panelId} className="mt-1 rounded-lg border border-border-default/70 bg-surface-panel/60 pb-1">
          <SectionHeader label="TASKS">
            <Link to="/tasks/backlog" className="text-accent hover:underline">
              Backlog
            </Link>
          </SectionHeader>
          {tasks.length === 0 ? (
            <None />
          ) : (
            <ul className="divide-y divide-border-default/50">
              {tasks.map((task) => (
                <li key={task.id} className={`flex items-center gap-2 px-3 py-1.5 text-sm ${taskId === task.id ? "bg-surface-active" : ""}`}>
                  <button
                    type="button"
                    onClick={() => openTask(task.id)}
                    title="Open task details"
                    className={`flex-1 truncate text-left hover:underline ${task.status === "done" ? "text-text-muted line-through" : "text-text-primary"}`}
                  >
                    {task.title}
                  </button>
                  {task.project_code && <ProjectTag code={task.project_code} color={task.project_color} />}
                  <Tag className={NEUTRAL_TAG}>{STATUS_LABELS[task.status]}</Tag>
                  {task.assignee && <span className="text-xs text-text-muted">👤 {task.assignee}</span>}
                  {task.deadline && (
                    <span className={`font-mono text-xs ${isOverdue(task) ? "text-accent" : "text-text-muted"}`}>{formatDay(task.deadline)}</span>
                  )}
                </li>
              ))}
            </ul>
          )}

          <SectionHeader label="NOTES" />
          {notes.length === 0 ? (
            <None />
          ) : (
            <ul className="divide-y divide-border-default/50">
              {notes.map((n) => {
                const folder = n.path.split("/").slice(0, -1).join(" / ");
                return (
                  <li key={n.path}>
                    <Link to={notePath(spaceId, n.path)} className="flex items-center gap-2 px-3 py-1.5 text-sm text-text-primary hover:bg-surface-hover">
                      <svg aria-hidden width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-text-muted">
                        <path d="M9.5 1.7H4a1.3 1.3 0 0 0-1.3 1.3v10a1.3 1.3 0 0 0 1.3 1.3h8a1.3 1.3 0 0 0 1.3-1.3V5.5z" />
                        <path d="M9.5 1.7v3.8h3.8M5.5 8.5h5M5.5 11h3.5" />
                      </svg>
                      <span className="truncate">{n.title}</span>
                      {folder && <span className="min-w-0 truncate font-mono text-xs text-text-muted">{folder}</span>}
                      <span className="ml-auto shrink-0 font-mono text-xs text-text-muted">{DIRECTION_LABEL[n.direction]}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}

          <SectionHeader label="CONVERSATIONS">
            <button type="button" onClick={() => startLinkedChat(spaceId, path)} className="text-accent hover:underline">
              New chat
            </button>
            <button ref={pickerRef} type="button" onClick={() => void openPicker()} aria-expanded={picker} className="text-accent hover:underline">
              + Link
            </button>
          </SectionHeader>
          <Popover anchor={pickerRef} open={picker} onClose={() => setPicker(false)} label="Link a conversation" role="dialog" align="end" className="w-72">
            <button
              type="button"
              onClick={() => {
                setPicker(false);
                startLinkedChat(spaceId, path);
              }}
              className="flex w-full items-center gap-2 border-b border-border-default px-2.5 py-2 text-left text-xs font-medium text-accent hover:bg-surface-hover"
            >
              + Start new linked chat
            </button>
            <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-muted">Link an existing chat</div>
            {all === null ? (
              <p className="px-2.5 pb-2 text-xs text-text-muted">Loading…</p>
            ) : unlinked.length === 0 ? (
              <p className="px-2.5 pb-2 text-xs text-text-muted">No other conversations in this space.</p>
            ) : (
              <div className="max-h-64 overflow-y-auto pb-1">
                {unlinked.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setPicker(false);
                      setChatThreadLink(spaceId, t.id, path, "link");
                    }}
                    className="flex w-full flex-col items-start gap-0.5 rounded px-2.5 py-1.5 text-left hover:bg-surface-hover"
                  >
                    <span className="w-full truncate text-xs text-text-primary">{t.title || "New chat"}</span>
                    <span className="text-[11px] text-text-muted">{chatTime(t.updatedAt)}</span>
                  </button>
                ))}
              </div>
            )}
          </Popover>
          {threads.length === 0 ? (
            <None />
          ) : (
            <ul className="divide-y divide-border-default/50">
              {threads.map((t) => {
                const count = t.entries?.length ?? 0;
                return (
                  <li key={t.id} className="group flex items-center gap-2 px-3 py-1.5 text-sm">
                    <button
                      type="button"
                      onClick={() => openChatThread(spaceId, t.id)}
                      title="Open in the Co-pilot chat"
                      className="flex-1 truncate text-left text-text-primary hover:underline"
                    >
                      {t.title || "New chat"}
                    </button>
                    <span className="shrink-0 text-xs text-text-muted">
                      {count} message{count === 1 ? "" : "s"} · {chatTime(t.updatedAt)}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setThreads((current) => current.filter((x) => x.id !== t.id));
                        setChatThreadLink(spaceId, t.id, path, "unlink");
                      }}
                      aria-label={`Unlink “${t.title}”`}
                      title="Unlink this conversation from the note"
                      className="shrink-0 rounded px-1 text-text-muted opacity-60 hover:bg-surface-hover hover:text-text-primary focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      ×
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
