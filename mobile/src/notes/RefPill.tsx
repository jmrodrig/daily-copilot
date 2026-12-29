import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { createContext, useContext, useEffect, useState } from "react";

import { isServerPath } from "../lib/localPaths";
import { apiUrl } from "../lib/platform";
import { taskIdFromHref, type RefKind } from "../lib/refs";
import { useSpace } from "../lib/space";
import { TASK_CHANGED, normTask, type TaskChange } from "../lib/tasksApi";
import { STATUS_LABELS, statusColor, type TaskItem, type TaskStatus } from "../lib/types";
import { useLongPress } from "./useLongPress";

/** The desktop's pill glyphs: a checked box for a task, a page for a note, a globe for a web link. */
export function PillIcon({ kind, size = 13, color }: { kind: RefKind; size?: number; color?: string }) {
  const tint = color ?? (kind === "task" ? "#f2b544" : kind === "note" ? "#6cb6ea" : "#97a5ae");
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="reference-pill-icon" style={{ color: tint }}>
      {kind === "task" && (
        <>
          <rect x="1.7" y="1.7" width="12.6" height="12.6" rx="2.5" />
          <path d="M4.8 8.2l2.2 2.2 4.2-4.6" />
        </>
      )}
      {kind === "note" && (
        <>
          <path d="M9.5 1.7H4a1.3 1.3 0 0 0-1.3 1.3v10a1.3 1.3 0 0 0 1.3 1.3h8a1.3 1.3 0 0 0 1.3-1.3V5.5z" />
          <path d="M9.5 1.7v3.8h3.8M5.5 8.5h5M5.5 11h3.5" />
        </>
      )}
      {kind === "url" && (
        <>
          <circle cx="8" cy="8" r="6.3" />
          <path d="M1.7 8h12.6M8 1.7c1.7 1.8 2.5 3.9 2.5 6.3S9.7 12.5 8 14.3C6.3 12.5 5.5 10.4 5.5 8S6.3 3.5 8 1.7z" />
        </>
      )}
    </svg>
  );
}

// ---- The task a pill points at: one shared cache, so a list of pills asks the backend once per task ---------------------------------
type Info = { status: TaskStatus } | null;
const TTL_MS = 30_000;
const cache = new Map<number, { info: Info; at: number }>();
const inflight = new Map<number, Promise<Info>>();
const listeners = new Set<(id: number) => void>();
let wired = false;

function wire() {
  if (wired) return;
  wired = true;
  // Any view saying a task changed keeps every pill for it current.
  window.addEventListener(TASK_CHANGED, (e) => {
    const change = (e as CustomEvent<TaskChange>).detail;
    if (change.deleted) cache.set(change.id, { info: null, at: Date.now() });
    else if (change.task?.status) cache.set(change.id, { info: { status: change.task.status }, at: Date.now() });
    else return;
    listeners.forEach((fn) => fn(change.id));
  });
}

/** A plain fetch (not the app's request helper): a task that is gone must not read as a dropped connection. */
function load(id: number): Promise<Info> {
  const pending = inflight.get(id);
  if (pending) return pending;
  const run = fetch(apiUrl(`/api/tasks/${id}`))
    .then(async (res): Promise<Info> => (res.ok ? { status: normTask((await res.json()) as TaskItem).status } : null))
    .catch((): Info => null)
    .then((info) => {
      cache.set(id, { info, at: Date.now() });
      inflight.delete(id);
      listeners.forEach((fn) => fn(id));
      return info;
    });
  inflight.set(id, run);
  return run;
}

/** The status of the task a pill points at: null until known, and for a task that's gone. Live: it follows task changes. */
export function useTaskPillInfo(taskId: number | null): Info {
  wire();
  const [, bump] = useState(0);
  useEffect(() => {
    if (taskId === null) return;
    const fn = (id: number) => id === taskId && bump((n) => n + 1);
    listeners.add(fn);
    const hit = cache.get(taskId);
    if (!hit || Date.now() - hit.at > TTL_MS) void load(taskId);
    return () => void listeners.delete(fn);
  }, [taskId]);
  return taskId === null ? null : (cache.get(taskId)?.info ?? null);
}

/** `[TO DO]` in the status colour, between a task pill's icon and its label. */
export function StatusTag({ status }: { status: TaskStatus }) {
  const { space } = useSpace();
  return (
    <span className="reference-pill-status" data-testid="pill-status" style={{ color: statusColor(space?.status_colors, status) }} title={STATUS_LABELS[status]}>
      [{STATUS_LABELS[status].toUpperCase()}]
    </span>
  );
}

/** What goes inside a pill: the icon, for a task its live status, then the (wrapping) label. */
export function PillContent({ kind, href, label }: { kind: RefKind; href: string; label: string }) {
  const { space } = useSpace();
  const id = kind === "task" ? taskIdFromHref(href) : null;
  const info = useTaskPillInfo(id);
  return (
    <>
      <PillIcon kind={kind} color={kind === "task" && info ? statusColor(space?.status_colors, info.status) : undefined} />
      {info && <StatusTag status={info.status} />}
      <span className="reference-pill-label">{label || href}</span>
    </>
  );
}

const NAMES: Record<RefKind, string> = { task: "Task", note: "Note", url: "Link" };

/** What a pill inside an editor may do besides sit there: a long-press on a task pill opens that task in place. */
export type RefPillActions = { onOpenTask?: (id: number) => void };
export const RefPillActionsContext = createContext<RefPillActions>({});

/** A pill inside a TipTap editor. A server path shows as the same inert text as everywhere else. */
export function MobilePillNodeView({ node, updateAttributes }: NodeViewProps) {
  const { kind, href, label } = node.attrs as { kind: RefKind; href: string; label: string };
  const inert = kind === "url" && isServerPath(href);
  const { onOpenTask } = useContext(RefPillActionsContext);
  const taskId = kind === "task" ? taskIdFromHref(href) : null;
  const open = !inert && taskId !== null && onOpenTask ? () => onOpenTask(taskId) : undefined;
  const press = useLongPress(open);

  // A title edited in a task's sheet follows into every pill for it (as on the desktop).
  useEffect(() => {
    if (taskId === null) return;
    const onChange = (e: Event) => {
      const c = (e as CustomEvent<TaskChange>).detail;
      if (c.id === taskId && c.source === "sheet" && c.task?.title && c.task.title !== label) updateAttributes({ label: c.task.title });
    };
    window.addEventListener(TASK_CHANGED, onChange);
    return () => window.removeEventListener(TASK_CHANGED, onChange);
  }, [taskId, label, updateAttributes]);

  return (
    <NodeViewWrapper
      as="span"
      className={inert ? "inert-path" : `reference-pill ${kind}`}
      contentEditable={false}
      data-reference-pill=""
      data-kind={kind}
      data-href={href}
      data-longpress={open ? "" : undefined}
      data-pressing={open ? String(press.pressing) : undefined}
      title={inert ? href : `${NAMES[kind] ?? "Link"}: ${label}`}
      {...(open ? { ...press.handlers, onDoubleClick: open, onClickCapture: (e: React.MouseEvent) => press.swallowClick() && e.stopPropagation() } : {})}
    >
      {inert ? href : <PillContent kind={kind} href={href} label={label} />}
    </NodeViewWrapper>
  );
}
