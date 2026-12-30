import type { Editor } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import { Color } from "@tiptap/extension-text-style";
import { Markdown } from "@tiptap/markdown";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, forwardRef } from "react";

import { Close, SparkleEdit } from "../components/icons";
import { Spinner, useToast } from "../components/ui";
import { getJson, isNetworkError, sendJson, ApiError } from "../lib/api";
import { useConnection } from "../lib/connection";
import { useVoiceActions } from "../lib/voiceContext";
import { isServerPath } from "../lib/localPaths";
import type { NoteFile } from "../lib/types";
import type { TaskItem as TaskRecord } from "../lib/types";
import EditorToolbar, { type ToolbarHandle } from "./EditorToolbar";
import NoteTaskCreate from "./NoteTaskCreate";
import { RefPillActionsContext } from "./RefPill";
import { createSlashExtension, SlashMenu, type SlashControl, type SlashItem, type SlashState } from "./mobileSlashCommand";
import { pasteWebUrl, startImageUpload } from "./editorShared";
import {
  AlignedBlocks,
  AlignedHeading,
  AlignedParagraph,
  BlockMath,
  ColoredTable,
  ColoredTableCell,
  ColoredTableHeader,
  ColoredTextStyle,
  DesktopBlockGuard,
  NoteBlocks,
  InlineMath,
  NoteLink,
  ReferencePill,
  SizedImage,
} from "./mobileNoteFormatting";
import NoteReferences from "./NoteReferences";
import { ListenNoteContext, type ListenNoteContextValue } from "./MobileListenWidget";
import { fileStem } from "./NewNoteSheet";
import { UploadChip } from "./uploads";

export type SaveState = "saved" | "dirty" | "saving" | "failed" | "offline" | "empty";

export type EditorHandle = {
  /** Saves anything unsaved; resolves once it has (or failed). */
  flush: () => Promise<void>;
  /** The note as last edited: for the viewer when the editor closes. */
  snapshot: () => { path: string; title: string; tags: string[]; content: string };
};

/**
 * Whether a note has enough to name (mirrors the backend's `extract_title_source` and its 15-character / 3-word floor):
 * prose plus a finished recording's dialogue or text; the JSON of other desktop widgets doesn't count.
 */
export function hasSuggestibleContent(markdown: string): boolean {
  const parts: string[] = [];
  let fence: { marker: string; lang: string; body: string[] } | null = null;
  for (const raw of markdown.split("\n")) {
    const m = /^ {0,3}(`{3,}|~{3,})\s*([\w-]*)/.exec(raw);
    if (fence) {
      if (m && m[1][0] === fence.marker[0] && m[1].length >= fence.marker.length && !m[2]) {
        if (fence.lang === "listen") {
          try {
            const d = JSON.parse(fence.body.join("\n")) as { dialogue?: unknown; full_text?: unknown };
            const text = Array.isArray(d.dialogue)
              ? d.dialogue.map((l) => (l && typeof l === "object" ? String((l as { text?: unknown }).text ?? "") : String(l))).join(" ")
              : String(d.dialogue ?? "");
            parts.push(text.trim() ? text : String(d.full_text ?? ""));
          } catch {
            // not a readable payload
          }
        }
        fence = null;
      } else fence.body.push(raw);
      continue;
    }
    if (m) fence = { marker: m[1], lang: m[2].toLowerCase(), body: [] };
    else parts.push(raw);
  }
  const text = parts.join(" ").replace(/\s+/g, " ").trim();
  return text.length >= 15 && text.split(" ").length >= 3;
}

/** Whether a title is still a placeholder (blank, "Untitled", a generated meeting title, or a stamped Quick note / Meeting file name). */
export function isPlaceholderTitle(title: string): boolean {
  return /^(untitled(\s+meeting on\s.*)?|(quick note|meeting) \d{4}-\d{2}-\d{2} \d{2}-\d{2}(_\d+)?)?$/i.test(title.trim());
}

const DEBOUNCE_MS = 2000;
const RETRY_MS = 5000;
const cleanTag = (raw: string) => raw.trim().replace(/^#+/, "").trim().toLowerCase().replace(/\s+/g, "-");

type Props = {
  spaceId: number;
  note: NoteFile;
  title: string;
  focusBody: boolean;
  onPath: (path: string) => void;
  onSaveState: (s: SaveState) => void;
  onOpenTask: (id: number) => void;
  onOpenNote: (path: string) => void;
  onOpenChat: (threadId: string) => void;
  onNewChat: (notePath: string, prompt?: string) => void;
  /** A Quick note starts without a file: where it will be created (read when its first content arrives). */
  getFolder?: () => string;
};

const pad = (n: number) => String(n).padStart(2, "0");
const quickStamp = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}`;

/**
 * The draft editor. Saving is automatic: two seconds after the last real change (`transaction.docChanged`, a title edit
 * or a tag edit), and straight away when the editor loses focus, the page is hidden or closed, or the screen is left.
 * Desktop widgets show as locked cards that can't be removed or changed; tables keep their shape; nothing else is
 * rewritten, so a note edited here reads the same on the desktop.
 */
const MobileNoteEditor = forwardRef<EditorHandle, Props>(function MobileNoteEditor({ spaceId, note, title: initialTitle, focusBody, onPath, onSaveState, onOpenTask, onOpenNote, onOpenChat, onNewChat, getFolder }, ref) {
  const pathRef = useRef(note.path);
  const [notePath, setNotePath] = useState(note.path);
  const voice = useVoiceActions();
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  // Held in a ref: a parent that passes a new function on every render must not make `flush` a new function (a changed
  // `flush` re-runs the "back online" effect, which saves early).
  const onPathRef = useRef(onPath);
  onPathRef.current = onPath;
  const [titleText, setTitleText] = useState(initialTitle);
  const [tags, setTags] = useState<string[]>(() => (Array.isArray(note.frontmatter.tags) ? (note.frontmatter.tags as unknown[]).map(String) : []));
  const [conflict, setConflict] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState<string | null>(null);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [taskKey, setTaskKey] = useState(0);
  const [savedCount, setSavedCount] = useState(0);
  const connection = useConnection();
  const toast = useToast();
  const [canSuggest, setCanSuggest] = useState(() => hasSuggestibleContent(note.content));
  const [suggesting, setSuggesting] = useState(false);
  const suggestSeq = useRef(0);
  // The "/" menu and the task sheets a note can open (from "/", Attach → Create task).
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [creating, setCreating] = useState<{ title: string; from: number; to: number } | null>(null);
  const slashKey = useRef<(e: KeyboardEvent) => boolean>(() => false);
  const slashControl = useRef<SlashControl>({ dismissedFrom: null });
  const toolbar = useRef<ToolbarHandle | null>(null);

  const latest = useRef({ content: note.content, title: initialTitle, tags });
  const dirty = useRef({ body: false, title: false, tags: false });
  const inflight = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const conflictRef = useRef<string | null>(null);
  const mounted = useRef(true);
  const editorRef = useRef<Editor | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const saveStateRef = useRef<SaveState>("saved");
  const report = useCallback(
    (s: SaveState) => {
      saveStateRef.current = s;
      if (mounted.current) {
        onSaveState(s);
        if (s === "saved") setSavedCount((n) => n + 1);
      }
    },
    [onSaveState],
  );
  conflictRef.current = conflict;

  const anyDirty = () => dirty.current.body || dirty.current.title || dirty.current.tags;

  const isEmpty = () => !latest.current.title.trim() && !latest.current.content.trim() && latest.current.tags.length === 0;

  /** A Quick note's first save: the file is created now (never before there is something to keep), once. */
  const create = async () => {
    if (isEmpty()) {
      dirty.current = { body: false, title: false, tags: false };
      report("empty");
      return;
    }
    const sent = { ...dirty.current };
    dirty.current = { body: false, title: false, tags: false };
    const title = latest.current.title.trim();
    const stem = fileStem(title) || `Quick note ${quickStamp()}`;
    const folder = getFolder?.() ?? "";
    report("saving");
    try {
      const res = await sendJson<NoteFile>("POST", "/api/notes", {
        space_id: spaceId,
        path: folder ? `${folder}/${stem}` : stem,
        ...(title && { title }),
        content: latest.current.content,
        ...(latest.current.tags.length > 0 && { tags: latest.current.tags }),
        unique: true,
      });
      pathRef.current = res.path;
      if (mounted.current) {
        setNotePath(res.path);
        onPathRef.current(res.path);
        setTaskKey((k) => k + 1);
      }
      report(anyDirty() ? "dirty" : "saved");
    } catch (err) {
      dirty.current = { body: dirty.current.body || sent.body, title: dirty.current.title || sent.title, tags: dirty.current.tags || sent.tags };
      report(isNetworkError(err) ? "offline" : "failed");
      if (isNetworkError(err)) timer.current = setTimeout(() => void flushRef.current(), RETRY_MS);
    }
  };

  const flush = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    if (inflight.current) {
      await inflight.current;
      if (!anyDirty()) return;
    }
    const send = async () => {
      if (pathRef.current === "") return create();
      // A title that already failed with a 409 isn't resent until it changes again (the body still is).
      const wantTitle = dirty.current.title && latest.current.title.trim() !== "" && latest.current.title.trim() !== conflictRef.current;
      const sending = { body: dirty.current.body, title: wantTitle, tags: dirty.current.tags };
      if (!sending.body && !sending.title && !sending.tags) {
        if (!anyDirty()) report("saved");
        return;
      }
      if (sending.body) dirty.current.body = false;
      if (sending.title) dirty.current.title = false;
      if (sending.tags) dirty.current.tags = false;
      report("saving");
      try {
        const res = await sendJson<NoteFile>("PUT", "/api/notes/file", {
          space_id: spaceId,
          path: pathRef.current,
          ...(sending.body && { content: latest.current.content }),
          ...(sending.title && { title: latest.current.title.trim() }),
          ...(sending.tags && { tags: latest.current.tags }),
        });
        if (res.path !== pathRef.current) {
          voiceRef.current.retargetNote(pathRef.current, res.path);
          pathRef.current = res.path;
          if (mounted.current) {
            setNotePath(res.path);
            onPathRef.current(res.path);
          }
        }
        if (mounted.current) setTaskKey((k) => k + 1);
        report(anyDirty() ? "dirty" : "saved");
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && sending.title) {
          // Another note already has that name: say so, keep the title and edits as they are, and save the rest.
          if (mounted.current) setConflict(latest.current.title.trim());
          conflictRef.current = latest.current.title.trim();
          if (sending.body) dirty.current.body = true;
          if (sending.tags) dirty.current.tags = true;
          if (dirty.current.body || dirty.current.tags) return send();
          report("saved");
          return;
        }
        if (sending.body) dirty.current.body = true;
        if (sending.title) dirty.current.title = true;
        if (sending.tags) dirty.current.tags = true;
        report(isNetworkError(err) ? "offline" : "failed");
        // A dropped connection is retried by itself; a refusal waits for the user (Retry) or the next edit.
        if (isNetworkError(err)) timer.current = setTimeout(() => void flushRef.current(), RETRY_MS);
      }
    };
    const run = send();
    inflight.current = run.finally(() => {
      inflight.current = null;
    });
    await inflight.current;
    // Edits made while it saved.
    if (anyDirty() && saveStateRef.current !== "failed" && saveStateRef.current !== "offline") schedule();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaceId, report]);

  const schedule = useCallback(() => {
    clearTimeout(timer.current);
    if (pathRef.current === "" && isEmpty()) {
      report("empty");
      return;
    }
    report("dirty");
    timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
  }, [flush, report]);

  const flushRef = useRef(flush);
  flushRef.current = flush;

  // ---- The editor ----------------------------------------------------------------------------------------------------
  const extensions = useMemo(
    () => [
      StarterKit.configure({ link: false, paragraph: false, heading: false }),
      NoteLink.configure({ openOnClick: false, protocols: ["file"], isAllowedUri: (url, { defaultValidate }) => isServerPath(url) || defaultValidate(url) }),
      AlignedParagraph,
      AlignedHeading,
      AlignedBlocks,
      TextAlign.configure({ types: ["heading", "paragraph"], alignments: ["left", "center", "right"] }),
      ColoredTextStyle,
      Color,
      TaskList,
      TaskItem.configure({ nested: true }),
      // Cells' text is editable; there are no row or column commands, so a table keeps the shape it was saved in.
      TableKit.configure({ table: false, tableCell: false, tableHeader: false }),
      ColoredTable.configure({ resizable: false }),
      ColoredTableCell,
      ColoredTableHeader,
      SizedImage.configure({ inline: true, allowBase64: false }),
      ...NoteBlocks,
      DesktopBlockGuard,
      InlineMath,
      BlockMath,
      Markdown,
      ReferencePill,
      UploadChip,
      createSlashExtension({ onState: setSlash, onKey: (e) => slashKey.current(e), control: slashControl.current }),
    ],
    [],
  );

  const keepCaretVisible = useCallback((editor: Editor) => {
    const box = scroller.current;
    if (!box || !editor.isFocused) return;
    try {
      const caret = editor.view.coordsAtPos(editor.state.selection.head);
      const rect = box.getBoundingClientRect();
      if (caret.bottom > rect.bottom - 24) box.scrollTop += caret.bottom - rect.bottom + 48;
      else if (caret.top < rect.top + 16) box.scrollTop -= rect.top - caret.top + 48;
    } catch {
      // position not in the DOM yet
    }
  }, []);

  const editor = useEditor({
    extensions,
    content: note.content,
    contentType: "markdown",
    editable: true,
    editorProps: {
      attributes: { class: "note-body", "aria-label": "Note body", spellcheck: "true", autocapitalize: "sentences", enterkeyhint: "enter" },
      // A pasted web address becomes a link pill (never a server path).
      handlePaste: pasteWebUrl(() => editorRef.current),
    },
    // Only a real change to the document counts as an edit (not selection, focus or a decoration).
    onUpdate: ({ editor, transaction, appendedTransactions }) => {
      editor.view.dom.setAttribute("data-empty", String(editor.isEmpty));
      if (!transaction.docChanged && !appendedTransactions.some((tr) => tr.docChanged)) return;
      latest.current.content = editor.getMarkdown();
      setCanSuggest(hasSuggestibleContent(latest.current.content));
      // A recording's own update of its widget is already on disk (the backend wrote it): not an edit to save.
      if (transaction.getMeta("skipAutoSave")) return;
      dirty.current.body = true;
      schedule();
    },
    onSelectionUpdate: ({ editor }) => keepCaretVisible(editor),
    onBlur: () => void flushRef.current(),
    onCreate: ({ editor }) => {
      editor.view.dom.setAttribute("data-empty", String(editor.isEmpty));
      if (focusBody) editor.commands.focus("end");
    },
  });
  editorRef.current = editor;

  useImperativeHandle(
    ref,
    () => ({
      flush: () => flushRef.current(),
      snapshot: () => ({ path: pathRef.current, title: latest.current.title, tags: latest.current.tags, content: latest.current.content }),
    }),
    [],
  );

  // Flush when the page is hidden or closed, and when the screen is left.
  useEffect(() => {
    mounted.current = true;
    const hide = () => {
      if (document.visibilityState === "hidden") void flushRef.current();
    };
    const leave = () => void flushRef.current();
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    window.addEventListener("online", leave);
    return () => {
      window.removeEventListener("online", leave);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
      void flushRef.current();
      mounted.current = false;
    };
  }, []);

  // A recording of this note finished: its widget shows the result, and the note may have been renamed after its topic.
  useEffect(
    () =>
      voiceRef.current.onResult((widgetId, result, session) => {
        if (session.notePath !== pathRef.current) return;
        const { note_path, note_title, note_updated: _updated, ...block } = result;
        const ed = editorRef.current;
        if (ed && !ed.isDestroyed) {
          ed.state.doc.descendants((node, pos) => {
            if (node.type.name !== "listen") return true;
            try {
              if ((JSON.parse(String(node.attrs.data)) as { id?: string }).id === widgetId) {
                ed.view.dispatch(ed.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, data: JSON.stringify(block) }).setMeta("listenUpdate", true).setMeta("skipAutoSave", true));
              }
            } catch {
              // not a readable payload
            }
            return false;
          });
        }
        if (ed && !ed.isDestroyed) {
          latest.current.content = ed.getMarkdown();
          setCanSuggest(hasSuggestibleContent(latest.current.content));
        }
        if (note_path && note_path !== pathRef.current) {
          pathRef.current = note_path;
          setNotePath(note_path);
        }
        if (note_title && !dirty.current.title) {
          setTitleText(note_title);
          latest.current.title = note_title;
        }
      }),
    [],
  );

  // Back online: send what was held.
  useEffect(() => {
    if (connection === "connected" && anyDirty()) void flush();
  }, [connection, flush]);

  // ---- Title and tags ------------------------------------------------------------------------------------------------------
  const titleBox = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = titleBox.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [titleText]);

  const changeTitle = (value: string) => {
    setTitleText(value);
    latest.current.title = value;
    dirty.current.title = true;
    // A manual edit while a suggestion is in flight wins over it.
    suggestSeq.current++;
    setSuggesting(false);
    // A title the user typed is never replaced by the meeting's topic.
    const s = voiceRef.current.getSession();
    if (s && s.notePath === pathRef.current) voiceRef.current.markTitleEdited(s.widgetId);
    if (conflictRef.current && value.trim() !== conflictRef.current) setConflict(null);
    schedule();
  };

  const suggestTitle = async () => {
    if (suggesting) return;
    const seq = ++suggestSeq.current;
    const prevTitle = latest.current.title;
    setSuggesting(true);
    try {
      const res = await sendJson<{ title: string | null }>("POST", "/api/notes/suggest-title", { content: latest.current.content });
      if (!mounted.current || seq !== suggestSeq.current) return;
      if (res.title) {
        changeTitle(res.title);
        toast("Title suggested", "ok", { label: "Undo", onClick: () => changeTitle(prevTitle) });
      } else toast("Couldn't suggest a title from this note yet");
    } catch (err) {
      if (mounted.current && seq === suggestSeq.current) toast(isNetworkError(err) ? "Can't reach the server" : err instanceof Error ? err.message : "Couldn't suggest a title", "error");
    } finally {
      if (mounted.current && seq === suggestSeq.current) setSuggesting(false);
    }
  };

  const commitTags = (next: string[]) => {
    setTags(next);
    latest.current.tags = next;
    dirty.current.tags = true;
    schedule();
  };
  const addTag = (raw: string) => {
    const tag = cleanTag(raw);
    if (tag && !tags.some((t) => t.toLowerCase() === tag)) commitTags([...tags, tag]);
    setTagInput(null);
  };
  useEffect(() => {
    if (tagInput === null || allTags.length) return;
    getJson<string[]>(`/api/spaces/${spaceId}/tags`)
      .then(setAllTags)
      .catch(() => {});
  }, [tagInput, allTags.length, spaceId]);
  const tagSuggestions =
    tagInput !== null
      ? allTags.filter((t) => !tags.some((x) => x.toLowerCase() === t.toLowerCase()) && t.toLowerCase().includes(cleanTag(tagInput))).slice(0, 12)
      : [];

  const onFiles = (files: File[]) => {
    if (editorRef.current) files.forEach((f) => startImageUpload(editorRef.current!, spaceId, f));
  };

  const pickSlash = (item: SlashItem) => {
    const ed = editorRef.current;
    if (!ed || !slash) return;
    const { from, to } = slash;
    ed.chain().focus().deleteRange({ from, to }).run();
    setSlash(null);
    if (item.kind === "task") setCreating({ title: "", from, to: from });
    else toolbar.current?.openPopover(item.kind === "link-task" ? "task" : item.kind === "link-note" ? "note" : "link");
  };

  /** Attach → Create task: the selected words (if any) become the title and are replaced by the new task's pill. */
  const startCreateFromSelection = () => {
    const ed = editorRef.current;
    if (!ed) return;
    const { from, to } = ed.state.selection;
    setCreating({ title: from === to ? "" : ed.state.doc.textBetween(from, to, " ").trim(), from, to });
  };

  const taskCreated = (task: TaskRecord) => {
    const ed = editorRef.current;
    const at = creating;
    setCreating(null);
    setTaskKey((k) => k + 1);
    if (!ed || !at) return;
    const size = ed.state.doc.content.size;
    ed.chain()
      .focus()
      .insertContentAt({ from: Math.min(at.from, size), to: Math.min(at.to, size) }, [
        { type: "referencePill", attrs: { kind: "task", href: `/tasks/backlog?taskId=${task.id}`, label: task.title } },
        { type: "text", text: " " },
      ])
      .run();
  };

  const listenCtx = useMemo<ListenNoteContextValue>(
    () => ({
      notePath,
      spaceId,
      flush: () => flushRef.current(),
      onPromptChat: (path, prompt) => void flushRef.current().then(() => onNewChat(pathRef.current || path, prompt)),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [notePath, spaceId],
  );

  return (
    <ListenNoteContext.Provider value={listenCtx}>
    <RefPillActionsContext.Provider value={{ onOpenTask }}>
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className="scroll-y min-h-0 flex-1 px-4 pb-6 pt-3" data-testid="editor-scroll">
        <div className="flex items-start gap-2">
          <textarea
            ref={titleBox}
            rows={1}
            value={titleText}
            onChange={(e) => changeTitle(e.target.value.replace(/\n/g, " "))}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                editorRef.current?.commands.focus("start");
              }
            }}
            onBlur={() => void flush()}
            placeholder="Untitled"
            aria-label="Title"
            enterKeyHint="next"
            aria-invalid={!!conflict}
            className={`block min-w-0 flex-1 resize-none overflow-hidden bg-transparent text-[22px] font-semibold leading-7 text-text-primary placeholder:text-text-muted/60 focus:outline-none ${conflict ? "underline decoration-accent decoration-2 underline-offset-4" : ""}`}
          />
          {canSuggest && isPlaceholderTitle(titleText) && (
            <button
              type="button"
              data-testid="suggest-title"
              disabled={suggesting}
              aria-busy={suggesting}
              aria-label={suggesting ? "Suggesting a name…" : "Suggest a name from the note"}
              onClick={() => void suggestTitle()}
              className="mt-[2px] flex h-8 w-8 flex-none items-center justify-center rounded-full border border-border-light bg-surface-raised text-accent active:bg-surface-active disabled:opacity-60"
            >
              {suggesting ? <Spinner size={14} /> : <SparkleEdit size={18} />}
            </button>
          )}
        </div>

        {conflict && (
          <div role="alert" data-testid="title-conflict" className="mt-2 flex items-start gap-2 rounded-xl border border-accent/50 bg-accent/10 p-3 text-sm text-text-primary">
            <p className="min-w-0 flex-1">
              Another note in this folder is already called “{conflict}”. Your edits are saved; pick a different title to rename this note.
            </p>
            <button type="button" aria-label="Dismiss" onClick={() => setConflict(null)} className="-m-2 flex h-11 w-11 flex-none items-center justify-center text-text-muted">
              <Close size={18} />
            </button>
          </div>
        )}

        <div className="mt-1.5 flex flex-wrap items-center gap-1.5" role="group" aria-label="Tags">
          {tags.map((t) => (
            <span key={t} className="flex h-[26px] items-center rounded-full border border-border-light bg-surface-raised pl-2.5 font-mono text-xs text-text-secondary">
              #{t}
              <button
                type="button"
                aria-label={`Remove tag ${t}`}
                onClick={() => commitTags(tags.filter((x) => x !== t))}
                className="-my-2 flex h-11 w-9 items-center justify-center text-text-muted"
              >
                <Close size={14} />
              </button>
            </span>
          ))}
          {tagInput === null ? (
            <button type="button" onClick={() => setTagInput("")} className="flex h-7 items-center px-2 text-xs font-medium text-accent">
              + Add tag
            </button>
          ) : (
            <input
              autoFocus
              aria-label="New tag"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") {
                  e.preventDefault();
                  addTag(tagInput);
                } else if (e.key === "Escape") setTagInput(null);
              }}
              onBlur={() => setTimeout(() => setTagInput((cur) => (cur !== null && cleanTag(cur) ? (addTag(cur), null) : null)), 120)}
              enterKeyHint="done"
              autoCapitalize="none"
              placeholder="tag"
              className="h-11 w-32 rounded-lg border border-border-light bg-surface-panel px-3 font-mono text-text-primary"
            />
          )}
        </div>
        {tagInput !== null && tagSuggestions.length > 0 && (
          <div className="no-scrollbar -mx-4 mt-1 flex gap-2 overflow-x-auto px-4" role="listbox" aria-label="Tag suggestions">
            {tagSuggestions.map((t) => (
              <button
                key={t}
                type="button"
                role="option"
                aria-selected={false}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => addTag(t)}
                className="flex h-9 flex-none items-center rounded-full border border-border-light bg-surface-raised px-3 font-mono text-xs text-text-secondary"
              >
                #{t}
              </button>
            ))}
          </div>
        )}

        <div className="mt-2" hidden={!notePath}>
          {notePath && <NoteReferences notePath={notePath} onOpenTask={onOpenTask} onOpenNote={(p) => void flush().then(() => onOpenNote(p))} onOpenChat={(id) => void flush().then(() => onOpenChat(id))} refreshKey={taskKey + savedCount} />}
        </div>

        <div className="relative mt-3">
          <EditorContent editor={editor} />
        </div>
      </div>
      {editor && <EditorToolbar editor={editor} spaceId={spaceId} onFiles={onFiles} notePath={pathRef.current} onCreateTask={startCreateFromSelection} handleRef={toolbar} />}
      {slash && <SlashMenu state={slash} onPick={pickSlash} onDismiss={() => { slashControl.current.dismissedFrom = slash.from; setSlash(null); }} keyRef={slashKey} />}
      {creating && <NoteTaskCreate notePath={pathRef.current} initialTitle={creating.title} onCreated={taskCreated} onClose={() => setCreating(null)} />}
    </div>
    </RefPillActionsContext.Provider>
    </ListenNoteContext.Provider>
  );
});

export default MobileNoteEditor;
