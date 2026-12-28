import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import Sheet, { SheetRow } from "../components/Sheet";
import { ChevronDown, ChevronLeft, ChevronRight, Close, Doc, Dots, Plus, Trash, Warning, Edit as EditIcon } from "../components/icons";
import { Avatar, AvatarCluster, DueDate, FieldLabel, StatusChip } from "./bits";
import { Button, Spinner, tint, useToast } from "../components/ui";
import { isNetworkError, message } from "../lib/api";
import { useConnection } from "../lib/connection";
import { usePeople } from "../lib/people";
import { useLayerHistory } from "../lib/platform";
import { useSpace } from "../lib/space";
import {
  announceTaskChange,
  applyPatch,
  assigneesPatch,
  createLink,
  deleteLink,
  deleteTask,
  editComment,
  fetchDependencies,
  fetchTags,
  fetchTask,
  isOverdue,
  patchTask,
  postComment,
  PRIORITIES,
  removeComment,
  statusChangeComment,
  useLinksChanged,
} from "../lib/tasksApi";
import { PRIORITY_LABELS, STATUS_LABELS, type CustomFieldDef, type CustomFieldValue, type TaskDependencies, type TaskItem, type TaskLinkItem, type TaskPatch, type TaskStatus } from "../lib/types";
import NoteMarkdown from "../notes/NoteMarkdown";
import { ConfirmSheet, OptionSheet, StatusMoveSheet } from "./Pickers";
import { NotePickerSheet, TaskPickerSheet } from "./TaskPicker";

type SaveState = { state: "idle" | "saving" | "saved" | "failed"; at?: string };

const cleanTag = (raw: string) => raw.trim().replace(/^#+/, "").trim().toLowerCase().replace(/\s+/g, "-");
const hhmm = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
/** A long note path with its folders folded away and its file name kept: `C7801/…/Weekly sync.md`. */
const midTruncate = (s: string, max = 26) => {
  if (s.length <= max) return s;
  const parts = s.split("/");
  const file = parts[parts.length - 1];
  return parts.length > 2 ? `${parts[0]}/…/${file}` : `…/${file}`;
};
const stamp = (iso: string) => iso.slice(0, 16).replace("T", " ");
const mergePatch = (a: TaskPatch, b: TaskPatch): TaskPatch => {
  const out: TaskPatch = { ...a, ...b };
  if (a.custom_fields || b.custom_fields) out.custom_fields = { ...a.custom_fields, ...b.custom_fields };
  return out;
};

function useAutoGrow(ref: React.RefObject<HTMLTextAreaElement>, value: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, value]);
}

const cell = "flex h-14 w-full min-w-0 items-center gap-2 rounded-xl border border-border-light bg-surface-panel px-3 text-left text-[16px] text-text-primary disabled:opacity-60";

function Field({ label, span = false, children, htmlFor }: { label: string; span?: boolean; children: ReactNode; htmlFor?: string }) {
  return (
    <div className={`min-w-0 ${span ? "col-span-2" : "max-[360px]:col-span-2"}`}>
      <FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>
      {children}
    </div>
  );
}

type Picker =
  | { kind: "status" | "assignees" | "project" | "note" | "menu" | "delete" }
  | { kind: "discard"; close: boolean }
  | { kind: "field"; field: CustomFieldDef }
  | { kind: "dep"; rel: "blocked_by" | "blocks" }
  | { kind: "comment-menu" | "comment-delete"; id: string };

/**
 * A task, editable, on a tall sheet. Every edit saves by itself: text after 800ms (and when it loses focus), pickers at once.
 * Opening a dependency shows that task inside the same sheet, with a Back arrow.
 */
export default function TaskDetailSheet({ taskId, onClose, onOpenNote }: { taskId: number; onClose: () => void; onOpenNote: (path: string) => void }) {
  const [stack, setStack] = useState<number[]>([taskId]);
  const [lastProp, setLastProp] = useState(taskId);
  if (lastProp !== taskId) {
    setLastProp(taskId);
    setStack([taskId]);
  }
  const id = stack[stack.length - 1];
  return <TaskBody key={id} id={id} depth={stack.length} onPop={() => setStack((s) => s.slice(0, -1))} onPush={(n) => setStack((s) => [...s, n])} onClose={onClose} onOpenNote={onOpenNote} />;
}

function TaskBody({ id, depth, onPop, onPush, onClose, onOpenNote }: { id: number; depth: number; onPop: () => void; onPush: (id: number) => void; onClose: () => void; onOpenNote: (path: string) => void }) {
  const { space, spaceId, projects } = useSpace();
  const { people, me } = usePeople(spaceId);
  const toast = useToast();
  const offline = useConnection() === "offline";
  const [task, setTaskState] = useState<TaskItem | null>(null);
  const taskRef = useRef<TaskItem | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>({ state: "idle" });
  const [picker, setPicker] = useState<Picker | null>(null);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [closeError, setCloseError] = useState<string | null>(null);

  const setTask = useCallback((t: TaskItem) => {
    taskRef.current = t;
    setTaskState(t);
  }, []);

  const load = useCallback(() => {
    setLoadError(null);
    fetchTask(id)
      .then(setTask)
      .catch((err) => setLoadError(message(err)));
  }, [id, setTask]);
  useEffect(load, [load]);
  useEffect(() => {
    void fetchTags(spaceId).then(setAllTags);
  }, [spaceId]);

  // ---- Auto-save: edits are applied to the screen at once and sent as one merged PATCH, one request at a time. ----------
  const pending = useRef<TaskPatch>({});
  const inflight = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const mounted = useRef(true);
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const report = (s: SaveState) => mounted.current && setSave(s);
  const hasPending = () => Object.keys(pending.current).length > 0;

  const flush = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    for (;;) {
      if (inflight.current) await inflight.current.catch(() => {});
      if (!hasPending()) return;
      const sending = pending.current;
      pending.current = {};
      report({ state: "saving" });
      const request = patchTask(id, sending);
      inflight.current = request.then(
        () => undefined,
        () => undefined,
      );
      try {
        await request;
      } catch (err) {
        pending.current = mergePatch(sending, pending.current);
        report({ state: "failed" });
        throw err;
      }
      if (!hasPending()) {
        report({ state: "saved", at: hhmm() });
        if (taskRef.current) announceTaskChange({ id, task: taskRef.current, source: "sheet" });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  const queue = useCallback(
    (patch: TaskPatch, now = false) => {
      if (!taskRef.current) return;
      pending.current = mergePatch(pending.current, patch);
      setTask(applyPatch(taskRef.current, patch, projectsRef.current));
      report({ state: "saving" });
      clearTimeout(timer.current);
      if (now) void flushRef.current().catch(() => {});
      else timer.current = setTimeout(() => void flushRef.current().catch(() => {}), 800);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setTask],
  );

  // Leaving (Back, the scrim, another task): what is still pending is sent on the way out.
  useEffect(
    () => () => {
      mounted.current = false;
      clearTimeout(timer.current);
      if (Object.keys(pending.current).length) void flushRef.current().catch((err) => toast(`Couldn't save the changes to task #${id}: ${isNetworkError(err) ? "no connection" : message(err)}`, "error"));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ---- Local drafts of text fields ---------------------------------------------------------------------------------------
  const [title, setTitle] = useState("");
  const [dates, setDates] = useState<{ start: string; due: string }>({ start: "", due: "" });
  const [descEdit, setDescEdit] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [editingComment, setEditingComment] = useState<{ id: string; text: string } | null>(null);
  const [depsOpen, setDepsOpen] = useState(false);
  const [deps, setDeps] = useState<TaskDependencies | null>(null);
  const [armed, setArmed] = useState(true);
  const discarded = useRef(false);
  const deleted = useRef(false);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const loadedId = useRef<number | null>(null);
  if (task && loadedId.current !== task.id) {
    loadedId.current = task.id;
    setTitle(task.title);
    setDates({ start: task.start_date ?? "", due: task.deadline ?? "" });
  }
  useAutoGrow(titleRef, title);
  useAutoGrow(commentRef, comment);

  const loadDeps = useCallback(() => {
    fetchDependencies(id)
      .then(setDeps)
      .catch(() => setDeps({ blocked_by: [], blocks: [] }));
  }, [id]);
  useEffect(loadDeps, [loadDeps]);
  useLinksChanged(loadDeps);

  const descDirty = descEdit !== null && task !== null && descEdit !== task.description;
  // Back with an unsaved description asks first: the guard is one more history entry above the sheet's own.
  useLayerHistory(descDirty && armed, () => {
    setArmed(false);
    setPicker({ kind: "discard", close: true });
  });

  const closeAll = async () => {
    if (descDirty) return setPicker({ kind: "discard", close: true });
    setCloseError(null);
    try {
      await flush();
      onClose();
    } catch (err) {
      setCloseError(isNetworkError(err) ? "Couldn't save: no connection. Your changes are kept here; retry, or go back." : `Couldn't save: ${message(err)}`);
    }
  };
  const sheetClose = () => (depth > 1 ? onPop() : onClose());

  const openTaskHere = async (taskIdToOpen: number) => {
    try {
      await flush();
      onPush(taskIdToOpen);
    } catch {
      toast("Save the changes to this task first (Retry), then open the next one.", "error");
    }
  };

  const schema = space?.custom_fields_schema ?? [];
  const startAfterDue = !!dates.start && !!dates.due && dates.start > dates.due;
  const commitDates = (next: { start: string; due: string }) => {
    setDates(next);
    if (!task || (!!next.start && !!next.due && next.start > next.due)) return;
    const patch: TaskPatch = {};
    if (next.start !== (task.start_date ?? "")) patch.start_date = next.start || null;
    if (next.due !== (task.deadline ?? "")) patch.deadline = next.due || null;
    if (Object.keys(patch).length) queue(patch, true);
  };

  const moveStatus = async (to: TaskStatus, _elig: TaskItem[], text: string | null) => {
    if (!task) return;
    await flush();
    const from = task.status;
    await patchTask(id, { status: to });
    let next = applyPatch(task, { status: to }, projects);
    if (text) {
      const withComment = await postComment(id, statusChangeComment(from, to, text), me?.name ?? null);
      next = { ...next, comments: withComment.comments };
    }
    setTask(next);
    report({ state: "saved", at: hhmm() });
    announceTaskChange({ id, task: next, source: "sheet" });
  };

  const post = async () => {
    const text = comment.trim();
    if (!text || commentBusy) return;
    setCommentBusy(true);
    setCommentError(null);
    try {
      const updated = await postComment(id, text, me?.name ?? null);
      if (taskRef.current) setTask({ ...taskRef.current, comments: updated.comments });
      setComment("");
      announceTaskChange({ id, task: taskRef.current ?? undefined, source: "sheet" });
    } catch (err) {
      setCommentError(isNetworkError(err) ? "Couldn't post: no connection. Your comment is kept." : `Couldn't post: ${message(err)}`);
    } finally {
      setCommentBusy(false);
    }
  };

  const withComments = async (run: () => Promise<TaskItem>) => {
    const updated = await run();
    if (taskRef.current) setTask({ ...taskRef.current, comments: updated.comments });
  };

  const addTag = (raw: string) => {
    const t = cleanTag(raw);
    setTagInput(null);
    if (!t || !task || task.tags.some((x) => x.toLowerCase() === t)) return;
    queue({ tags: [...task.tags, t] }, true);
  };

  const fieldPatch = (f: CustomFieldDef, value: CustomFieldValue | null, now = true) => queue({ custom_fields: { [f.id]: value } }, now);

  const tagSuggestions =
    tagInput !== null && task
      ? allTags.filter((t) => !task.tags.some((x) => x.toLowerCase() === t.toLowerCase()) && t.toLowerCase().includes(cleanTag(tagInput))).slice(0, 12)
      : [];

  const saveLabel =
    save.state === "saving" ? (
      "saving…"
    ) : save.state === "saved" ? (
      `saved ${save.at}`
    ) : save.state === "failed" ? (
      <button type="button" onClick={() => void flush().catch(() => {})} className="-my-3 h-11 font-medium text-danger underline">
        couldn't save · Retry
      </button>
    ) : (
      ""
    );

  const header = (
    <div className="px-2 pb-2 pt-1">
      <div className="flex items-center">
        {depth > 1 && (
          <button type="button" aria-label="Back to the previous task" onClick={() => void flush().then(onPop, () => toast("Save the changes first (Retry).", "error"))} className="flex h-11 w-11 flex-none items-center justify-center text-text-primary">
            <ChevronLeft size={22} />
          </button>
        )}
        <div className={`min-w-0 flex-1 truncate font-mono text-xs tracking-[0.08em] text-text-muted ${depth > 1 ? "" : "pl-2"}`} data-testid="task-sheet-title">
          TASK #{id} · {space?.name ?? ""}
        </div>
        <button type="button" aria-label="Task menu" aria-haspopup="dialog" onClick={() => setPicker({ kind: "menu" })} className="flex h-11 w-11 flex-none items-center justify-center text-text-secondary">
          <Dots size={20} />
        </button>
        <button type="button" aria-label="Close task" onClick={() => void closeAll()} className="flex h-11 w-11 flex-none items-center justify-center text-text-primary">
          <Close size={22} />
        </button>
      </div>
      <div className="flex min-h-[22px] items-center gap-3 px-2">
        {task && <StatusChip task={task} />}
        <span role="status" aria-live="polite" data-testid="save-status" data-state={save.state} className={`font-mono text-xs ${save.state === "failed" ? "text-danger" : "text-text-muted"}`}>
          {offline ? "offline · read only" : saveLabel}
        </span>
      </div>
      {closeError && (
        <p role="alert" className="mt-1 px-2 text-sm text-danger">
          {closeError}
        </p>
      )}
    </div>
  );

  const footer = task ? (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void post();
      }}
      className="pb-1"
    >
      {commentError && (
        <p role="alert" className="mb-1 text-sm text-danger">
          {commentError}
        </p>
      )}
      <div className="flex items-end gap-2">
        <textarea ref={commentRef} rows={1} aria-label="Add a comment" value={comment} disabled={offline} placeholder="Add a comment…" onChange={(e) => setComment(e.target.value)} className="max-h-32 min-h-12 min-w-0 flex-1 resize-none rounded-xl border border-border-light bg-surface-panel px-3 py-3 text-text-primary" />
        <Button type="submit" busy={commentBusy} disabled={!comment.trim() || offline} className="!h-12 flex-none !px-5">
          Post
        </Button>
      </div>
    </form>
  ) : undefined;

  const mainSheet = (
    <Sheet tall label={`Task ${id}`} onClose={sheetClose} header={header} footer={footer}>
      {loadError && (
        <div role="alert" className="px-4 pb-4">
          <p className="text-text-primary">Couldn't load this task</p>
          <p className="break-words font-mono text-xs text-text-muted">{loadError}</p>
          <button type="button" className="mt-3 h-11 rounded-xl border border-border-light px-4 text-sm font-medium" onClick={load}>
            Try again
          </button>
        </div>
      )}
      {!task && !loadError && (
        <div className="flex justify-center p-10 text-text-muted" data-testid="task-sheet-loading">
          <Spinner size={22} />
        </div>
      )}
      {task && (
        <fieldset disabled={offline} className="m-0 min-w-0 border-0 p-0">
          <div className="px-4 pb-3 pt-1">
            <textarea
              ref={titleRef}
              rows={1}
              aria-label="Title"
              value={title}
              enterKeyHint="done"
              onChange={(e) => {
                setTitle(e.target.value);
                if (e.target.value.trim()) queue({ title: e.target.value.trim() });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              onBlur={() => {
                if (!title.trim()) setTitle(task.title);
                void flush().catch(() => {});
              }}
              className="block w-full resize-none overflow-hidden bg-transparent !text-[20px] font-semibold !leading-[26px] text-text-primary outline-none"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="task-tags">
              {task.tags.map((t) => (
                <span key={t} className="inline-flex h-9 items-center rounded-full border border-border-light pl-3 font-mono text-xs text-text-secondary">
                  #{t}
                  <button type="button" aria-label={`Remove tag ${t}`} onClick={() => queue({ tags: task.tags.filter((x) => x !== t) }, true)} className="-my-1 flex h-11 w-10 items-center justify-center text-text-muted">
                    <Close size={14} />
                  </button>
                </span>
              ))}
              {tagInput === null ? (
                <button type="button" onClick={() => setTagInput("")} className="flex h-11 items-center gap-1 rounded-full px-3 font-mono text-xs text-accent">
                  <Plus size={14} /> Tag
                </button>
              ) : (
                <input
                  autoFocus
                  aria-label="New tag"
                  value={tagInput}
                  placeholder="tag"
                  enterKeyHint="done"
                  autoCapitalize="none"
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === ",") {
                      e.preventDefault();
                      addTag(tagInput);
                    } else if (e.key === "Escape") setTagInput(null);
                  }}
                  onBlur={() => setTimeout(() => setTagInput((cur) => (cur !== null && cleanTag(cur) ? (addTag(cur), null) : null)), 120)}
                  className="h-11 w-32 rounded-lg border border-border-light bg-surface-panel px-3 font-mono text-text-primary"
                />
              )}
            </div>
            {tagInput !== null && tagSuggestions.length > 0 && (
              <div className="no-scrollbar -mx-4 mt-1 flex gap-2 overflow-x-auto px-4" role="listbox" aria-label="Tag suggestions">
                {tagSuggestions.map((t) => (
                  <button key={t} type="button" role="option" aria-selected={false} onPointerDown={(e) => e.preventDefault()} onClick={() => addTag(t)} className="flex h-11 flex-none items-center rounded-full border border-border-light bg-surface-raised px-3 font-mono text-xs text-text-secondary">
                    #{t}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3 px-4 pb-4" data-testid="task-grid">
            <Field label="Status">
              <button type="button" className={cell} aria-label={`Status: ${STATUS_LABELS[task.status]}`} aria-haspopup="dialog" onClick={() => setPicker({ kind: "status" })}>
                <span className="min-w-0 flex-1 truncate">{STATUS_LABELS[task.status]}</span>
                <ChevronDown size={16} className="flex-none text-text-muted" />
              </button>
            </Field>
            <Field label="Priority" htmlFor="t-priority">
              <div className="relative">
                <select id="t-priority" value={task.priority} onChange={(e) => queue({ priority: e.target.value as TaskItem["priority"] }, true)} className={`${cell} appearance-none pr-9`}>
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY_LABELS[p]}
                    </option>
                  ))}
                </select>
                <ChevronDown size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-text-muted" />
              </div>
            </Field>
            <Field label="Start date" htmlFor="t-start">
              <input id="t-start" type="date" value={dates.start} aria-invalid={startAfterDue} onChange={(e) => commitDates({ ...dates, start: e.target.value })} className={`${cell} font-mono ${startAfterDue ? "!border-danger" : ""}`} />
            </Field>
            <Field label="Due date" htmlFor="t-due">
              <input id="t-due" type="date" value={dates.due} aria-invalid={startAfterDue} onChange={(e) => commitDates({ ...dates, due: e.target.value })} className={`${cell} font-mono ${startAfterDue ? "!border-danger" : isOverdue(task) ? "!border-accent text-accent" : ""}`} />
            </Field>
            {(startAfterDue || isOverdue(task)) && (
              <p role={startAfterDue ? "alert" : undefined} className={`col-span-2 -mt-1 font-mono text-xs ${startAfterDue ? "text-danger" : "text-accent"}`} data-testid="date-note">
                {startAfterDue ? `Start date is after the due date.${dates.start === (task.start_date ?? "") && dates.due === (task.deadline ?? "") ? "" : " Not saved yet."}` : `overdue · due ${task.deadline}`}
              </p>
            )}
            <Field label="Assignees" span>
              <button type="button" className={cell} aria-label={`Assignees: ${task.assignees.join(", ") || "none"}`} aria-haspopup="dialog" onClick={() => setPicker({ kind: "assignees" })}>
                {task.assignees.length ? (
                  <>
                    <AvatarCluster names={task.assignees} people={people} max={4} />
                    <span className="min-w-0 flex-1 truncate">{task.assignees.join(", ")}</span>
                  </>
                ) : (
                  <span className="min-w-0 flex-1 text-text-muted">Unassigned</span>
                )}
                <ChevronDown size={16} className="flex-none text-text-muted" />
              </button>
            </Field>
            <Field label="Project" span>
              <button type="button" className={cell} aria-label={`Project: ${task.project_code ?? "none"}`} aria-haspopup="dialog" onClick={() => setPicker({ kind: "project" })}>
                {task.project_code ? (
                  <>
                    <span className="block h-2.5 w-2.5 flex-none rounded-full" style={{ background: task.project_color ?? "#6CB6EA" }} />
                    <span className="min-w-0 flex-1 truncate font-mono">{task.project_code}</span>
                  </>
                ) : (
                  <span className="min-w-0 flex-1 text-text-muted">No project</span>
                )}
                <ChevronDown size={16} className="flex-none text-text-muted" />
              </button>
            </Field>
            {schema.map((f) => (
              <CustomField key={f.id} field={f} value={task.custom_fields[f.id]} onSet={(v, now) => fieldPatch(f, v, now)} onFlush={() => void flush().catch(() => {})} onPick={() => setPicker({ kind: "field", field: f })} />
            ))}
          </div>

          <section className="border-t border-border px-4 py-3" aria-label="Linked note">
            <h3 className="mb-2 font-mono text-xs uppercase tracking-[0.08em] text-text-muted">Linked note</h3>
            {task.note_path ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void flush().then(
                      () => onOpenNote(task.note_path!),
                      () => toast("Save the changes first (Retry), then open the note.", "error"),
                    )
                  }
                  className="flex h-12 min-w-0 flex-1 items-center gap-2 rounded-xl border border-border-light bg-surface-panel px-3 text-left"
                  aria-label={`Open note ${task.note_path}`}
                  title={task.note_path}
                >
                  <Doc size={18} className="flex-none text-text-muted" />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-text-primary">{midTruncate(task.note_path)}</span>
                  <ChevronRight size={16} className="flex-none text-text-muted" />
                </button>
                <button type="button" onClick={() => queue({ note_path: null }, true)} className="h-11 flex-none px-3 text-sm font-medium text-text-secondary">
                  Unlink
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => setPicker({ kind: "note" })} className="flex h-11 items-center gap-2 text-[16px] font-medium text-accent">
                <Plus size={16} /> Link note
              </button>
            )}
          </section>

          <section className="border-t border-border px-4 py-1" aria-label="Dependencies">
            <button type="button" aria-expanded={depsOpen} onClick={() => setDepsOpen((o) => !o)} className="flex min-h-12 w-full items-center gap-2 text-left">
              <h3 className="font-mono text-xs uppercase tracking-[0.08em] text-text-muted">Dependencies</h3>
              <span className="min-w-0 flex-1 truncate text-right font-mono text-xs text-text-secondary" data-testid="dep-summary">
                {deps ? `${deps.blocked_by.length} blocked by · ${deps.blocks.length} blocks` : "…"}
              </span>
              <ChevronDown size={16} className={`flex-none text-text-muted transition-transform ${depsOpen ? "rotate-180" : ""}`} />
            </button>
            {depsOpen && deps && (
              <div className="pb-2">
                <DepGroup title="Blocked by" items={deps.blocked_by} onOpen={(n) => void openTaskHere(n)} onUnlink={(l) => void unlink(l)} onAdd={() => setPicker({ kind: "dep", rel: "blocked_by" })} />
                <DepGroup title="Blocks" items={deps.blocks} onOpen={(n) => void openTaskHere(n)} onUnlink={(l) => void unlink(l)} onAdd={() => setPicker({ kind: "dep", rel: "blocks" })} />
              </div>
            )}
          </section>

          <section className="border-t border-border px-4 py-3" aria-label="Description">
            <div className="mb-2 flex items-center">
              <h3 className="flex-1 font-mono text-xs uppercase tracking-[0.08em] text-text-muted">Description</h3>
              {descEdit === null && (
                <button type="button" onClick={() => setDescEdit(task.description)} className="-my-2 flex h-11 items-center gap-1 px-2 text-sm font-medium text-accent">
                  <EditIcon size={16} /> Edit description
                </button>
              )}
            </div>
            {descEdit !== null ? (
              <div>
                <textarea aria-label="Description" autoFocus rows={7} value={descEdit} onChange={(e) => setDescEdit(e.target.value)} className="w-full rounded-xl border border-border-light bg-surface-panel px-3 py-2 font-mono !text-[16px] text-text-primary" />
                <div className="mt-2 flex gap-3">
                  <Button tone="secondary" className="flex-1" onClick={() => (descDirty ? setPicker({ kind: "discard", close: false }) : setDescEdit(null))}>
                    Cancel
                  </Button>
                  <Button
                    className="flex-1"
                    onClick={() => {
                      queue({ description: descEdit }, true);
                      setDescEdit(null);
                    }}
                  >
                    Save
                  </Button>
                </div>
              </div>
            ) : task.description.trim() ? (
              <div className="!text-[14px] !leading-[22px]" data-testid="task-description">
                <NoteMarkdown content={task.description} handlers={{ onOpenTask: (n) => void openTaskHere(n), onOpenNote: (p) => onOpenNote(p), onOpenImage: () => {} }} />
              </div>
            ) : (
              <p className="text-sm text-text-muted">No description.</p>
            )}
          </section>

          <section className="border-t border-border px-4 pb-4 pt-3" aria-label="Discussion">
            <h3 className="mb-2 font-mono text-xs uppercase tracking-[0.08em] text-text-muted">Discussion · {task.comments.length}</h3>
            {!task.comments.length && <p className="text-sm text-text-muted">No comments yet.</p>}
            <ul className="space-y-3">
              {task.comments.map((c) => (
                <li key={c.id} className="flex gap-3" data-testid="comment">
                  <Avatar name={c.author ?? "?"} person={people.find((p) => p.name === c.author)} size={28} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 truncate text-sm font-medium text-text-primary">{c.author ?? "Anonymous"}</span>
                      <span className="flex-1 font-mono text-xs text-text-muted">{stamp(c.created_at)}{c.updated_at ? " · edited" : ""}</span>
                      <button type="button" aria-label="Comment actions" onClick={() => setPicker({ kind: "comment-menu", id: c.id })} className="-my-2 -mr-2 flex h-11 w-11 flex-none items-center justify-center text-text-muted">
                        <Dots size={18} />
                      </button>
                    </div>
                    {editingComment?.id === c.id ? (
                      <div>
                        <textarea aria-label="Edit comment" autoFocus rows={3} value={editingComment.text} onChange={(e) => setEditingComment({ id: c.id, text: e.target.value })} className="w-full rounded-xl border border-border-light bg-surface-panel px-3 py-2 text-text-primary" />
                        <div className="mt-2 flex gap-3">
                          <Button tone="secondary" className="flex-1 !h-11" onClick={() => setEditingComment(null)}>
                            Cancel
                          </Button>
                          <Button
                            className="flex-1 !h-11"
                            disabled={!editingComment.text.trim()}
                            onClick={() =>
                              void withComments(() => editComment(id, c.id, editingComment.text.trim())).then(
                                () => setEditingComment(null),
                                (err) => toast(message(err), "error"),
                              )
                            }
                          >
                            Save
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="!text-[14px] !leading-[22px]">
                        <NoteMarkdown content={c.text} handlers={{ onOpenTask: (n) => void openTaskHere(n), onOpenNote: (p) => onOpenNote(p), onOpenImage: () => {} }} />
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </fieldset>
      )}
    </Sheet>
  );

  async function unlink(link: TaskLinkItem) {
    try {
      await deleteLink(link.link_id);
    } catch (err) {
      toast(message(err), "error");
    }
  }

  const commentTarget = picker && (picker.kind === "comment-menu" || picker.kind === "comment-delete") ? task?.comments.find((c) => c.id === picker.id) : undefined;

  return (
    <>
      {mainSheet}
      {task && picker?.kind === "status" && (
        <StatusMoveSheet
          tasks={[task]}
          onMove={moveStatus}
          onClose={() => setPicker(null)}
        />
      )}
      {task && picker?.kind === "assignees" && (
        <OptionSheet
          title="Assignees"
          kind="Task"
          mode="multi"
          searchable
          searchLabel="Search people"
          allowCustom="Search or type a name…"
          options={people.map((p) => ({ value: p.name, label: p.name, sub: p.is_me ? "you" : (p.company ?? undefined) }))}
          selected={task.assignees}
          onApply={(names) => queue(assigneesPatch(names), true)}
          onClose={() => setPicker(null)}
        />
      )}
      {task && picker?.kind === "project" && (
        <OptionSheet
          title="Project"
          kind="Task"
          mode="single"
          searchable
          searchLabel="Search projects"
          clearLabel="No project"
          options={projects.map((p) => ({ value: String(p.id), label: p.code, sub: p.name, swatch: p.color ?? undefined }))}
          selected={task.project_id !== null ? [String(task.project_id)] : []}
          onPick={(v) => queue({ project_id: v === null ? null : Number(v) }, true)}
          onClose={() => setPicker(null)}
        />
      )}
      {task && picker?.kind === "note" && <NotePickerSheet onPick={(p) => queue({ note_path: p }, true)} onClose={() => setPicker(null)} />}
      {task && picker?.kind === "field" && (
        <OptionSheet
          title={picker.field.name}
          kind="Field"
          mode="single"
          searchable={picker.field.type === "person"}
          clearLabel="None"
          options={
            picker.field.type === "person"
              ? people.map((p) => ({ value: p.name, label: p.name }))
              : (picker.field.options ?? []).map((o) => ({ value: o, label: o, swatch: picker.field.colors?.[o] }))
          }
          selected={task.custom_fields[picker.field.id] !== undefined ? [String(task.custom_fields[picker.field.id])] : []}
          onPick={(v) => fieldPatch(picker.field, v)}
          onClose={() => setPicker(null)}
        />
      )}
      {task && picker?.kind === "dep" && (
        <TaskPickerSheet
          title={picker.rel === "blocked_by" ? "Blocked by" : "Blocks"}
          exclude={[id, ...(deps ? [...deps.blocked_by, ...deps.blocks].map((d) => d.task_id) : [])]}
          onPick={(other) => {
            const run = picker.rel === "blocked_by" ? createLink(other.id, id) : createLink(id, other.id);
            run.then(
              () => setDepsOpen(true),
              (err) => toast(message(err), "error"),
            );
          }}
          onClose={() => setPicker(null)}
        />
      )}
      {task && picker?.kind === "menu" && (
        <Sheet label="Task actions" onClose={() => setPicker(null)} header={<div className="px-4 pb-2 pt-3 font-mono text-xs text-text-muted">TASK #{id}</div>}>
          <div className="border-t border-border">
            <SheetRow icon={<Trash size={20} />} label="Delete task" danger onClick={() => setPicker({ kind: "delete" })} />
          </div>
        </Sheet>
      )}
      {task && picker?.kind === "delete" && (
        <ConfirmSheet
          title="Delete this task?"
          body={<>“{task.title}” is soft-deleted. You can bring it back from Version History on the desktop.</>}
          confirmLabel="Delete task"
          danger
          onConfirm={async () => {
            pending.current = {};
            await deleteTask(id);
            deleted.current = true;
          }}
          onClose={() => {
            setPicker(null);
            if (deleted.current) {
              toast("Task deleted");
              onClose();
            }
          }}
        />
      )}
      {task && picker?.kind === "discard" && (
        <ConfirmSheet
          title="Discard description changes?"
          body="You edited the description and haven't saved it."
          confirmLabel="Discard"
          danger
          onConfirm={() => {
            setDescEdit(null);
            discarded.current = true;
          }}
          onClose={() => {
            const leave = discarded.current && picker.close;
            discarded.current = false;
            setPicker(null);
            setArmed(true);
            // From the close button or Back the sheet goes too; from Cancel on the editor it stays.
            if (leave) onClose();
          }}
        />
      )}
      {task && commentTarget && picker?.kind === "comment-menu" && (
        <Sheet label="Comment actions" onClose={() => setPicker(null)} header={<div className="px-4 pb-2 pt-3 font-mono text-xs text-text-muted">COMMENT · {commentTarget.author ?? "Anonymous"}</div>}>
          <div className="border-t border-border">
            <SheetRow
              icon={<EditIcon size={20} />}
              label="Edit comment"
              onClick={() => {
                setEditingComment({ id: commentTarget.id, text: commentTarget.text });
                setPicker(null);
              }}
            />
            <SheetRow icon={<Trash size={20} />} label="Delete comment" danger onClick={() => setPicker({ kind: "comment-delete", id: commentTarget.id })} />
          </div>
        </Sheet>
      )}
      {task && commentTarget && picker?.kind === "comment-delete" && (
        <ConfirmSheet
          title="Delete this comment?"
          body="It is removed from the discussion."
          confirmLabel="Delete comment"
          danger
          onConfirm={() => withComments(() => removeComment(id, commentTarget.id))}
          onClose={() => setPicker(null)}
        />
      )}
    </>
  );
}

function DepGroup({ title, items, onOpen, onUnlink, onAdd }: { title: string; items: TaskLinkItem[]; onOpen: (id: number) => void; onUnlink: (l: TaskLinkItem) => void; onAdd: () => void }) {
  return (
    <div className="mt-1" role="group" aria-label={title}>
      <div className="flex items-center">
        <h4 className="flex-1 font-mono text-xs uppercase tracking-[0.08em] text-text-muted">{title}</h4>
        <button type="button" onClick={onAdd} aria-label={`Add to ${title}`} className="-mr-2 flex h-11 items-center gap-1 px-2 text-sm font-medium text-accent">
          <Plus size={14} /> Add
        </button>
      </div>
      {!items.length && <p className="pb-1 text-sm text-text-muted">None.</p>}
      <ul>
        {items.map((d) => (
          <li key={d.link_id} className="border-t border-border first:border-t-0" data-testid="dep-row">
            <div className="flex items-center">
              <button type="button" onClick={() => onOpen(d.task_id)} className="flex min-h-12 min-w-0 flex-1 flex-col items-start gap-0.5 py-1.5 text-left">
                <span className="flex w-full items-center gap-2">
                  <span className="flex-1 font-mono text-xs uppercase text-text-secondary">[{STATUS_LABELS[d.status]}]</span>
                  <DueDate task={{ deadline: d.deadline, status: d.status }} />
                </span>
                <span className="line-clamp-2 text-[15px] leading-5 text-text-primary">{d.title}</span>
              </button>
              <button type="button" aria-label={`Unlink ${d.title}`} onClick={() => onUnlink(d)} className="flex h-11 w-11 flex-none items-center justify-center text-text-muted">
                <Close size={16} />
              </button>
            </div>
            {d.conflict && (
              <p className="flex items-start gap-1.5 pb-2 text-sm text-accent" data-testid="dep-conflict">
                <Warning size={16} className="mt-0.5 flex-none" />
                <span>{d.conflict_reason ?? "The dates contradict this link."}</span>
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CustomField({ field, value, onSet, onFlush, onPick }: { field: CustomFieldDef; value: CustomFieldValue | undefined; onSet: (v: CustomFieldValue | null, now: boolean) => void; onFlush: () => void; onPick: () => void }) {
  const id = `cf-${field.id}`;
  if (field.type === "dropdown" || field.type === "person") {
    const color = field.type === "dropdown" && value !== undefined ? field.colors?.[String(value)] : undefined;
    return (
      <Field label={field.name} span={field.type === "person"}>
        <button type="button" className={cell} aria-label={`${field.name}: ${value ?? "none"}`} aria-haspopup="dialog" onClick={onPick} style={color ? { boxShadow: `inset 3px 0 0 ${color}`, background: tint(color, 0.1) } : undefined}>
          <span className={`min-w-0 flex-1 truncate ${value === undefined ? "text-text-muted" : ""}`}>{value === undefined ? "None" : String(value)}</span>
          <ChevronDown size={16} className="flex-none text-text-muted" />
        </button>
      </Field>
    );
  }
  if (field.type === "checkbox")
    return (
      <div className="col-span-2">
        <button type="button" role="switch" aria-checked={value === true} aria-label={field.name} onClick={() => onSet(value === true ? null : true, true)} className="flex min-h-11 w-full items-center gap-3">
          <span className="min-w-0 flex-1 text-left text-[16px] text-text-primary">{field.name}</span>
          <span className={`relative h-7 w-12 flex-none rounded-full border ${value === true ? "border-accent bg-accent/30" : "border-border-light bg-surface-panel"}`}>
            <span className={`absolute top-0.5 h-5 w-5 rounded-full transition-all ${value === true ? "left-[22px] bg-accent" : "left-0.5 bg-text-muted"}`} />
          </span>
        </button>
      </div>
    );
  if (field.type === "number" || field.type === "text" || field.type === "date")
    return (
      <Field label={field.name} htmlFor={id} span={field.type === "text"}>
        <input
          id={id}
          type={field.type === "date" ? "date" : "text"}
          inputMode={field.type === "number" ? "decimal" : undefined}
          value={value === undefined ? "" : String(value)}
          onChange={(e) => {
            const raw = e.target.value;
            if (raw === "") return onSet(null, field.type === "date");
            if (field.type === "number") return onSet(Number.isNaN(Number(raw)) ? raw : Number(raw), false);
            onSet(raw, field.type === "date");
          }}
          onBlur={onFlush}
          className={`${cell} ${field.type !== "text" ? "font-mono" : ""}`}
        />
      </Field>
    );
  // A field type this version doesn't know: shown, never edited.
  return (
    <Field label={field.name} span>
      <div className={`${cell} text-text-muted`}>{value === undefined ? "—" : String(value)}</div>
    </Field>
  );
}

