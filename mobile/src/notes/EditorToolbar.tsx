import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MutableRefObject, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { BulletList, Camera, Checklist, NumberedList, Image as ImageIcon, Link as LinkIcon, Notes, Paperclip, Plus, Redo, Send, Tasks as TasksIcon, Undo } from "../components/icons";
import { Button, Spinner } from "../components/ui";
import { fetchUrlMetadata, getJson } from "../lib/api";
import { isServerPath } from "../lib/localPaths";
import { noteHref, type RefPillAttrs } from "../lib/refs";
import { fetchTasks, matchesKeywords } from "../lib/tasksApi";
import { STATUS_LABELS, type NoteRecent, type TaskItem } from "../lib/types";
import { NO_FILTERS, taskQuery } from "../lib/views";

/** Text colours: the desktop palette, so a colour chosen here reads the same there. */
export const SWATCHES: { name: string; value: string }[] = [
  { name: "Red", value: "#ef6461" },
  { name: "Orange", value: "#f59e4b" },
  { name: "Yellow", value: "#f2d45c" },
  { name: "Green", value: "#56c8a8" },
  { name: "Blue", value: "#6cb6ea" },
  { name: "Purple", value: "#b7a3f2" },
  { name: "Pink", value: "#f28bc0" },
  { name: "Grey", value: "#97a5ae" },
];

type PopoverKind = "heading" | "color" | "attach" | "link" | "note" | "task";

/** What the "/" menu can ask of the toolbar: open one of the reference pickers. */
export type ToolbarHandle = { openPopover: (kind: "task" | "note" | "link") => void };

/** The right-hand Post / Send action a comment box folds into its formatting bar. */
export type SubmitAction = { label: string; disabled: boolean; busy: boolean; onSubmit: () => void };

function TbButton({
  label,
  onClick,
  active = false,
  disabled = false,
  children,
  buttonRef,
  expanded,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  children: ReactNode;
  buttonRef?: (el: HTMLButtonElement | null) => void;
  expanded?: boolean;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      aria-pressed={active}
      aria-haspopup={expanded !== undefined ? "dialog" : undefined}
      aria-expanded={expanded}
      disabled={disabled}
      // Keep the caret (and the keyboard) where they are.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`flex h-11 min-w-11 flex-none items-center justify-center rounded-lg px-1 text-[16px] font-semibold disabled:opacity-35 ${
        active ? "bg-accent/15 text-accent" : "text-text-secondary"
      }`}
    >
      {children}
    </button>
  );
}

/**
 * The formatting toolbar: the last child of the editor's column, so it rides above the keyboard. It scrolls sideways when it
 * doesn't fit (with an edge fade) and keeps Attach pinned at the right.
 */
export default function EditorToolbar({
  editor,
  spaceId,
  onFiles,
  notePath = "",
  embedded = false,
  hideHeading = false,
  submitAction,
  onCreateTask,
  handleRef,
}: {
  editor: Editor;
  spaceId: number;
  onFiles: (files: File[]) => void;
  notePath?: string;
  /** Inside a card (a comment box): no safe-area padding, and no top border of its own. */
  embedded?: boolean;
  /** No Text style button (comments have no headings). With `submitAction`, Attach moves into the strip, into the slot it left. */
  hideHeading?: boolean;
  submitAction?: SubmitAction;
  /** Adds `Create task` to the Attach menu. */
  onCreateTask?: () => void;
  handleRef?: MutableRefObject<ToolbarHandle | null>;
}) {
  const [open, setOpen] = useState<{ kind: PopoverKind; left: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const anchors = useRef<Record<string, HTMLButtonElement | null>>({});
  const [fade, setFade] = useState({ left: false, right: false });
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);

  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      task: e.isActive("taskList"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      h1: e.isActive("heading", { level: 1 }),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      color: (e.getAttributes("textStyle").color as string | undefined) ?? null,
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });

  const measure = () => {
    const el = strip.current;
    if (el) setFade({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
  };
  useLayoutEffect(measure, []);
  useEffect(() => {
    const el = strip.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const toggle = (kind: PopoverKind) => {
    if (open?.kind === kind) return setOpen(null);
    const btn = anchors.current[kind === "link" || kind === "note" || kind === "task" ? "attach" : kind];
    const box = root.current?.getBoundingClientRect();
    const rect = btn?.getBoundingClientRect();
    setOpen({ kind, left: rect && box ? rect.left - box.left + rect.width / 2 : 16 });
  };
  const close = () => setOpen(null);
  if (handleRef) {
    handleRef.current = {
      openPopover: (kind) => {
        const btn = anchors.current.attach;
        const box = root.current?.getBoundingClientRect();
        const rect = btn?.getBoundingClientRect();
        setOpen({ kind, left: rect && box ? rect.left - box.left + rect.width / 2 : 16 });
      },
    };
  }
  const attachInStrip = hideHeading && !!submitAction;
  const chain = () => editor.chain().focus();

  // Dismiss on a tap anywhere outside the popover and the toolbar.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!root.current?.contains(target) && !pop.current?.contains(target)) setOpen(null);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  // Inside a sheet's scrolling body a popover would be clipped by it: an embedded toolbar floats it over everything.
  const popover = (node: ReactNode) => (embedded ? createPortal(node, document.body) : node);
  const attachButton = (
    <TbButton label="Attach" expanded={open?.kind === "attach" || open?.kind === "link" || open?.kind === "note" || open?.kind === "task"} buttonRef={(el) => (anchors.current.attach = el)} onClick={() => toggle("attach")}>
      <Paperclip size={20} />
    </TbButton>
  );
  const heading = state.h1 ? "H1" : state.h2 ? "H2" : state.h3 ? "H3" : "H";

  return (
    <div
      ref={root}
      className={`chrome relative flex-none bg-surface-panel ${embedded ? "compact-toolbar" : "border-t border-border"}`}
      style={embedded ? undefined : { paddingBottom: "var(--sab)" }}
      data-testid="editor-toolbar"
    >
      {open && popover(
        <div
          ref={pop}
          role="dialog"
          aria-label={open.kind === "heading" ? "Text style" : open.kind === "color" ? "Text colour" : open.kind === "attach" ? "Attach" : open.kind === "link" ? "Web link" : open.kind === "task" ? "Reference a task" : "Reference a note"}
          className={`${embedded ? "fixed z-[80]" : "absolute bottom-full z-20"} chrome mb-2 animate-sheet-in rounded-xl border border-border-light bg-surface-raised p-1.5 shadow-2xl`}
          style={embedded ? fixedBox(open, root.current) : popoverBox(open, root.current?.clientWidth ?? 390)}
        >
          {open.kind === "heading" && (
            <div role="menu" className="flex flex-col">
              {[
                { label: "Paragraph", on: !state.h1 && !state.h2 && !state.h3, run: () => chain().setParagraph().run() },
                { label: "Heading 1", on: state.h1, run: () => chain().setHeading({ level: 1 }).run() },
                { label: "Heading 2", on: state.h2, run: () => chain().setHeading({ level: 2 }).run() },
                { label: "Heading 3", on: state.h3, run: () => chain().setHeading({ level: 3 }).run() },
              ].map((o) => (
                <button
                  key={o.label}
                  type="button"
                  role="menuitemradio"
                  aria-checked={o.on}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => {
                    o.run();
                    close();
                  }}
                  className={`flex h-11 items-center rounded-lg px-3 text-[16px] ${o.on ? "bg-accent/15 text-accent" : "text-text-primary"}`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          )}

          {open.kind === "color" && (
            <div>
              <div className="flex">
                {SWATCHES.map((s) => {
                  const on = state.color?.toLowerCase() === s.value;
                  return (
                    <button
                      key={s.value}
                      type="button"
                      aria-label={s.name}
                      aria-pressed={on}
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => {
                        chain().setColor(s.value).run();
                        close();
                      }}
                      className="flex h-11 min-w-10 flex-1 items-center justify-center rounded-lg"
                    >
                      <span className={`block h-7 w-7 rounded-full ${on ? "ring-2 ring-text-primary ring-offset-2 ring-offset-surface-raised" : "border border-black/30"}`} style={{ background: s.value }} />
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => {
                  chain().unsetColor().run();
                  close();
                }}
                className="mt-1 h-11 w-full rounded-lg border border-border-light text-sm font-medium text-text-secondary"
              >
                Reset colour
              </button>
            </div>
          )}

          {open.kind === "attach" && (
            <div role="menu" className="flex flex-col">
              {[
                { label: "Take photo", icon: <Camera size={20} />, run: () => camera.current?.click() },
                { label: "Choose from gallery", icon: <ImageIcon size={20} />, run: () => gallery.current?.click() },
                { label: "Web link", icon: <LinkIcon size={20} />, run: () => setOpen({ kind: "link", left: 16 }) },
                { label: "Reference note", icon: <Notes size={20} />, run: () => setOpen({ kind: "note", left: 16 }) },
                ...(onCreateTask ? [{ label: "Create task", icon: <Plus size={20} />, run: () => (close(), onCreateTask()) }] : []),
                { label: "Reference task", icon: <TasksIcon size={20} />, run: () => setOpen({ kind: "task", left: 16 }) },
              ].map((o) => (
                <button
                  key={o.label}
                  type="button"
                  role="menuitem"
                  onPointerDown={(e) => o.label.startsWith("Web") || o.label.startsWith("Reference") ? undefined : e.preventDefault()}
                  onClick={() => {
                    if (o.label === "Take photo" || o.label.startsWith("Choose")) close();
                    o.run();
                  }}
                  className="flex h-11 items-center gap-3 rounded-lg px-3 text-left text-[16px] text-text-primary"
                >
                  <span className="text-text-muted">{o.icon}</span>
                  {o.label}
                </button>
              ))}
            </div>
          )}

          {open.kind === "link" && <WebLinkForm editor={editor} onDone={close} />}
          {open.kind === "note" && <NotePicker editor={editor} spaceId={spaceId} currentPath={notePath} onDone={close} />}
          {open.kind === "task" && <TaskRefPicker editor={editor} spaceId={spaceId} onDone={close} />}
        </div>
      )}

      <div className="flex items-stretch">
        <div className="relative min-w-0 flex-1">
          <div ref={strip} onScroll={measure} className="no-scrollbar flex items-center gap-0.5 overflow-x-auto px-1.5 py-1" role="toolbar" aria-label="Formatting">
            <TbButton label="Undo" onClick={() => chain().undo().run()} disabled={!state.canUndo}>
              <Undo size={20} />
            </TbButton>
            <TbButton label="Redo" onClick={() => chain().redo().run()} disabled={!state.canRedo}>
              <Redo size={20} />
            </TbButton>
            <span className="mx-1 h-6 w-px flex-none bg-border-light" aria-hidden="true" />
            {attachInStrip ? (
              attachButton
            ) : (
              !hideHeading && (
                <TbButton label="Text style" active={heading !== "H"} expanded={open?.kind === "heading"} buttonRef={(el) => (anchors.current.heading = el)} onClick={() => toggle("heading")}>
                  <span className="font-mono text-sm">{heading}</span>
                </TbButton>
              )
            )}
            <TbButton label="Bold" active={state.bold} onClick={() => chain().toggleBold().run()}>
              <span className="font-bold">B</span>
            </TbButton>
            <TbButton label="Italic" active={state.italic} onClick={() => chain().toggleItalic().run()}>
              <span className="italic">I</span>
            </TbButton>
            <TbButton label="Strikethrough" active={state.strike} onClick={() => chain().toggleStrike().run()}>
              <span className="line-through">S</span>
            </TbButton>
            <TbButton label="Bullet list" active={state.bullet} onClick={() => chain().toggleBulletList().run()}>
              <BulletList size={20} />
            </TbButton>
            <TbButton label="Numbered list" active={state.ordered} onClick={() => chain().toggleOrderedList().run()}>
              <NumberedList size={20} />
            </TbButton>
            <TbButton label="Checklist" active={state.task} onClick={() => chain().toggleTaskList().run()}>
              <Checklist size={20} />
            </TbButton>
            <TbButton label="Text colour" active={!!state.color} expanded={open?.kind === "color"} buttonRef={(el) => (anchors.current.color = el)} onClick={() => toggle("color")}>
              <span className="flex flex-col items-center leading-none">
                <span>A</span>
                <span className="mt-0.5 block h-[3px] w-4 rounded-full" style={{ background: state.color ?? "#5d6e79" }} />
              </span>
            </TbButton>
          </div>
          {fade.left && <span className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-surface-panel to-transparent" aria-hidden="true" />}
          {fade.right && <span className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-surface-panel to-transparent" aria-hidden="true" data-testid="toolbar-fade" />}
        </div>
        {(!attachInStrip || submitAction) && (
          <div className="flex flex-none items-center border-l border-border px-1.5 py-1">
            {attachInStrip && submitAction ? (
              <button
                type="button"
                aria-label={submitAction.label}
                disabled={submitAction.disabled || submitAction.busy}
                // Tapping Post must not blur the editor first (the blur would hide the bar before the click lands).
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={submitAction.onSubmit}
                data-testid="submit-action"
                className={`flex h-11 min-w-11 flex-none items-center justify-center rounded-lg px-1 ${submitAction.disabled ? "text-text-muted opacity-50" : "bg-accent/15 text-accent"}`}
              >
                {submitAction.busy ? <Spinner /> : <Send size={20} />}
              </button>
            ) : (
              attachButton
            )}
          </div>
        )}
      </div>

      <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" data-testid="camera-input" onChange={(e) => takeFiles(e.target, onFiles)} />
      <input ref={gallery} type="file" accept="image/*" multiple className="hidden" data-testid="gallery-input" onChange={(e) => takeFiles(e.target, onFiles)} />
    </div>
  );
}

/** Where a popover sits: centred over its button where it can be, kept 8px inside the screen (no transform, which the entrance animation would override). */
function popoverBox(open: { kind: PopoverKind; left: number }, rootWidth: number): React.CSSProperties {
  if (open.kind === "link" || open.kind === "note" || open.kind === "task") return { left: 8, width: rootWidth - 16 };
  const wanted = open.kind === "color" ? 350 : open.kind === "attach" ? 240 : 180;
  const width = Math.min(wanted, rootWidth - 16);
  const left = Math.min(Math.max(open.left - width / 2, 8), rootWidth - 8 - width);
  return { left, width };
}

/** The same placement for an embedded toolbar's popover, in screen coordinates and kept inside the room above the toolbar. */
function fixedBox(open: { kind: PopoverKind; left: number }, el: HTMLElement | null): React.CSSProperties {
  const rect = el?.getBoundingClientRect();
  const vw = window.innerWidth;
  if (!rect) return { left: 8, width: vw - 16, bottom: 0 };
  const wide = open.kind === "link" || open.kind === "note" || open.kind === "task";
  const wanted = wide ? vw - 16 : open.kind === "color" ? 350 : open.kind === "attach" ? 240 : 180;
  const width = Math.min(wanted, vw - 16);
  const left = wide ? 8 : Math.min(Math.max(rect.left + open.left - width / 2, 8), vw - 8 - width);
  return { left, width, bottom: window.innerHeight - rect.top, maxHeight: Math.max(160, rect.top - 16), overflowY: "auto" };
}

function takeFiles(input: HTMLInputElement, onFiles: (files: File[]) => void) {
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (files.length) onFiles(files);
}

function pill(editor: Editor, attrs: RefPillAttrs) {
  editor
    .chain()
    .focus()
    .insertContent([{ type: "referencePill", attrs }, { type: "text", text: " " }])
    .run();
}

/** A typed or pasted web address as an http(s) URL, or null (server paths and other schemes are refused). */
export function normalizeWebUrl(raw: string): string | null {
  const trimmed: string = raw.trim();
  if (!trimmed || /\s/.test(trimmed) || isServerPath(trimmed)) return null;
  let v: string = trimmed;
  v = v.replace(/^(https?:\/\/)(?=https?:\/\/)/i, "");
  if (/^https?:\/\/\S+$/i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[^/\s]+:\d+(\/|$)/.test(v)) return null;
  if (/^[^/\s.]+(\.[^/\s.]+)+([/?#:]\S*)?$/.test(v)) return `https://${v}`;
  return null;
}

function WebLinkForm({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const normalized = normalizeWebUrl(url);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const href = normalized;
    if (!href) return;
    setBusy(true);
    // The page's own title if the backend can read it; the plain link if not.
    const title = await fetchUrlMetadata(href);
    pill(editor, { kind: "url", href, label: title ?? href });
    onDone();
  };
  return (
    <form onSubmit={submit} className="p-1">
      <label htmlFor="web-link" className="mb-1 block text-xs font-medium text-text-muted">
        Web link
      </label>
      <input
        id="web-link"
        data-autofocus
        autoFocus
        type="text"
        inputMode="url"
        placeholder="Paste or type a web link"
        autoCorrect="off"
        enterKeyHint="done"
        autoCapitalize="none"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-text-primary"
      />
      <Button type="submit" busy={busy} disabled={!normalized} className="mt-2 w-full">
        Insert link
      </Button>
    </form>
  );
}

function NotePicker({ editor, spaceId, currentPath, onDone }: { editor: Editor; spaceId: number; currentPath: string; onDone: () => void }) {
  const [notes, setNotes] = useState<NoteRecent[] | null>(null);
  const [q, setQ] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    getJson<NoteRecent[]>(`/api/notes/recent?space_id=${spaceId}`)
      .then(setNotes)
      .catch(() => setError(true));
  }, [spaceId]);
  const list = (notes ?? []).filter((n) => n.path !== currentPath && matchesKeywords(`${n.title} ${n.path} ${(n.tags ?? []).join(" ")}`, q)).slice(0, 30);
  return (
    <div className="p-1">
      <input
        type="search"
        aria-label="Find a note"
        placeholder="Find a note…"
        data-autofocus
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-text-primary"
      />
      <div className="scroll-y mt-1 max-h-52">
        {!notes && !error && (
          <div className="flex justify-center p-4 text-text-muted">
            <Spinner />
          </div>
        )}
        {error && <p className="p-3 text-sm text-danger">Couldn't load notes.</p>}
        {list.map((n) => (
          <button
            key={n.path}
            type="button"
            onClick={() => {
              pill(editor, { kind: "note", href: noteHref(spaceId, n.path), label: n.title });
              onDone();
            }}
            className="flex min-h-11 w-full flex-col justify-center rounded-lg px-3 py-1 text-left active:bg-surface-active"
          >
            <span className="truncate text-sm text-text-primary">{n.title}</span>
            <span className="truncate font-mono text-xs text-text-muted">{n.path}</span>
          </button>
        ))}
        {notes && !list.length && <p className="p-3 text-sm text-text-muted">No notes match.</p>}
      </div>
    </div>
  );
}

/** Inserts a task reference pill, `[title](/tasks/backlog?taskId=12 "ref:task")`: the same form the desktop's pills save. */
function TaskRefPicker({ editor, spaceId, onDone }: { editor: Editor; spaceId: number; onDone: () => void }) {
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const [q, setQ] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    fetchTasks(taskQuery(spaceId, NO_FILTERS))
      .then(setTasks)
      .catch(() => setError(true));
  }, [spaceId]);
  // Any order: "C7801 steel" and "steel C7801" find the same task.
  const list = (tasks ?? [])
    .filter((t) => matchesKeywords(`${t.title} #${t.id} ${t.id} ${t.project_code ?? ""} ${STATUS_LABELS[t.status]} ${t.tags.join(" ")} ${t.assignees.join(" ")}`, q, true))
    .slice(0, 30);
  return (
    <div className="p-1">
      <input type="search" aria-label="Find a task" placeholder="Find a task…" data-autofocus autoFocus value={q} onChange={(e) => setQ(e.target.value)} className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-text-primary" />
      <div className="scroll-y mt-1 max-h-52">
        {!tasks && !error && (
          <div className="flex justify-center p-4 text-text-muted">
            <Spinner />
          </div>
        )}
        {error && <p className="p-3 text-sm text-danger">Couldn't load tasks.</p>}
        {list.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              pill(editor, { kind: "task", href: `/tasks/backlog?taskId=${t.id}`, label: t.title });
              onDone();
            }}
            className="flex min-h-11 w-full flex-col justify-center rounded-lg px-3 py-1 text-left active:bg-surface-active"
          >
            <span className="truncate text-sm text-text-primary">{t.title}</span>
            <span className="truncate font-mono text-xs text-text-muted">
              #{t.id}
              {t.project_code ? ` · ${t.project_code}` : ""}
            </span>
          </button>
        ))}
        {tasks && !list.length && <p className="p-3 text-sm text-text-muted">No tasks match.</p>}
      </div>
    </div>
  );
}
