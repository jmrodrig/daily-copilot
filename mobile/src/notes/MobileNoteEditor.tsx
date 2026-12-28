import type { Editor } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import { Color } from "@tiptap/extension-text-style";
import { Markdown } from "@tiptap/markdown";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, forwardRef } from "react";

import { Close } from "../components/icons";
import { downscaleImage, fetchUrlMetadata, getJson, isNetworkError, sendJson, uploadImage, ApiError, message } from "../lib/api";
import { useConnection } from "../lib/connection";
import { isServerPath } from "../lib/localPaths";
import type { NoteFile } from "../lib/types";
import EditorToolbar from "./EditorToolbar";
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
  DesktopBlocks,
  InlineMath,
  NoteLink,
  ReferencePill,
  SizedImage,
} from "./mobileNoteFormatting";
import { LinkedTasks } from "./Tasks";
import { UploadChip, uploads } from "./uploads";

export type SaveState = "saved" | "dirty" | "saving" | "failed" | "offline";

export type EditorHandle = {
  /** Saves anything unsaved; resolves once it has (or failed). */
  flush: () => Promise<void>;
  /** The note as last edited: for the viewer when the editor closes. */
  snapshot: () => { path: string; title: string; tags: string[]; content: string };
};

const DEBOUNCE_MS = 2000;
const RETRY_MS = 5000;
const cleanTag = (raw: string) => raw.trim().replace(/^#+/, "").trim().toLowerCase().replace(/\s+/g, "-");
let uid = 0;

type Props = {
  spaceId: number;
  note: NoteFile;
  title: string;
  focusBody: boolean;
  onPath: (path: string) => void;
  onSaveState: (s: SaveState) => void;
  onOpenTask: (id: number) => void;
};

/**
 * The draft editor. Saving is automatic: two seconds after the last real change (`transaction.docChanged`, a title edit
 * or a tag edit), and straight away when the editor loses focus, the page is hidden or closed, or the screen is left.
 * Desktop widgets show as locked cards that can't be removed or changed; tables keep their shape; nothing else is
 * rewritten, so a note edited here reads the same on the desktop.
 */
const MobileNoteEditor = forwardRef<EditorHandle, Props>(function MobileNoteEditor({ spaceId, note, title: initialTitle, focusBody, onPath, onSaveState, onOpenTask }, ref) {
  const pathRef = useRef(note.path);
  const [titleText, setTitleText] = useState(initialTitle);
  const [tags, setTags] = useState<string[]>(() => (Array.isArray(note.frontmatter.tags) ? (note.frontmatter.tags as unknown[]).map(String) : []));
  const [conflict, setConflict] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState<string | null>(null);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [taskKey, setTaskKey] = useState(0);
  const connection = useConnection();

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
      if (mounted.current) onSaveState(s);
    },
    [onSaveState],
  );
  conflictRef.current = conflict;

  const anyDirty = () => dirty.current.body || dirty.current.title || dirty.current.tags;

  const flush = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    if (inflight.current) {
      await inflight.current;
      if (!anyDirty()) return;
    }
    const send = async () => {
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
          pathRef.current = res.path;
          if (mounted.current) onPath(res.path);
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
  }, [spaceId, onPath, report]);

  const schedule = useCallback(() => {
    clearTimeout(timer.current);
    report("dirty");
    timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
  }, [flush, report]);

  const flushRef = useRef(flush);
  flushRef.current = flush;

  // ---- The editor ----------------------------------------------------------------------------------------------------
  const startUpload = useCallback(
    (editor: Editor, file: File) => {
      const id = `up${++uid}`;
      const controller = { abort: new AbortController() };
      const run = async () => {
        controller.abort = new AbortController();
        uploads.patch(id, { status: "uploading", progress: 0, error: undefined });
        try {
          const small = await downscaleImage(file);
          const res = await uploadImage(spaceId, small, { signal: controller.abort.signal, onProgress: (p) => uploads.patch(id, { progress: p }) });
          if (editor.isDestroyed) return;
          let at = -1;
          let size = 0;
          editor.state.doc.descendants((node, pos) => {
            if (node.type.name === "uploadChip" && node.attrs.id === id) {
              at = pos;
              size = node.nodeSize;
            }
          });
          uploads.delete(id);
          if (at >= 0) {
            editor
              .chain()
              .insertContentAt({ from: at, to: at + size }, { type: "paragraph", content: [{ type: "image", attrs: { src: res.url, alt: file.name.replace(/\.\w+$/, "") } }] })
              .run();
          }
        } catch (err) {
          if ((err as Error)?.name === "AbortError") return;
          uploads.patch(id, { status: "failed", error: isNetworkError(err) ? "offline" : message(err) });
        }
      };
      const remove = () => {
        controller.abort.abort();
        uploads.delete(id);
        if (editor.isDestroyed) return;
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === "uploadChip" && node.attrs.id === id) {
            editor.chain().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
            return false;
          }
          return true;
        });
      };
      uploads.set({ id, name: file.name, progress: 0, status: "uploading", cancel: remove, retry: () => void run() });
      editor.chain().focus().insertContent({ type: "uploadChip", attrs: { id } }).run();
      void run();
    },
    [spaceId],
  );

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
      ...DesktopBlocks,
      DesktopBlockGuard,
      InlineMath,
      BlockMath,
      Markdown,
      ReferencePill,
      UploadChip,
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
      // A pasted web address becomes a link pill (never a server path); its label is swapped for the page title when known.
      handlePaste: (view, event) => {
        const text = event.clipboardData?.getData("text/plain")?.trim() ?? "";
        const live = editorRef.current;
        if (!live || !/^https?:\/\/[^\s<>"]+$/i.test(text) || isServerPath(text)) return false;
        const { $from, from, to } = view.state.selection;
        if ($from.parent.type.spec.code || $from.marks().some((m) => m.type.spec.code)) return false;
        event.preventDefault();
        const custom = from !== to ? view.state.doc.textBetween(from, to, " ").trim() : "";
        live
          .chain()
          .focus()
          .insertContent([{ type: "referencePill", attrs: { kind: "url", href: text, label: custom || text } }, { type: "text", text: " " }])
          .run();
        if (!custom) {
          void fetchUrlMetadata(text).then((title) => {
            if (!title || live.isDestroyed) return;
            const { state } = live.view;
            const tr = state.tr;
            state.doc.descendants((node, pos) => {
              if (node.type.name === "referencePill" && node.attrs.kind === "url" && node.attrs.href === text && node.attrs.label === text) {
                tr.setNodeMarkup(pos, undefined, { ...node.attrs, label: title });
              }
            });
            if (tr.docChanged) live.view.dispatch(tr.setMeta("addToHistory", false));
          });
        }
        return true;
      },
    },
    // Only a real change to the document counts as an edit (not selection, focus or a decoration).
    onUpdate: ({ editor, transaction, appendedTransactions }) => {
      editor.view.dom.setAttribute("data-empty", String(editor.isEmpty));
      if (!transaction.docChanged && !appendedTransactions.some((tr) => tr.docChanged)) return;
      latest.current.content = editor.getMarkdown();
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
    if (conflictRef.current && value.trim() !== conflictRef.current) setConflict(null);
    schedule();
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
    if (editorRef.current) files.forEach((f) => startUpload(editorRef.current!, f));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className="scroll-y min-h-0 flex-1 px-4 pb-6 pt-3" data-testid="editor-scroll">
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
          className={`block w-full resize-none overflow-hidden bg-transparent text-[22px] font-semibold leading-7 text-text-primary placeholder:text-text-muted/60 focus:outline-none ${conflict ? "underline decoration-accent decoration-2 underline-offset-4" : ""}`}
        />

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

        <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label="Tags">
          {tags.map((t) => (
            <span key={t} className="flex h-8 items-center rounded-full border border-border-light bg-surface-raised pl-3 font-mono text-xs text-text-secondary">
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
            <button type="button" onClick={() => setTagInput("")} className="flex h-11 items-center px-2 text-sm font-medium text-accent">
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

        <div className="mt-3">
          <LinkedTasks notePath={pathRef.current} onOpen={onOpenTask} compact refreshKey={taskKey} />
        </div>

        <div className="relative mt-4">
          <EditorContent editor={editor} />
        </div>
      </div>
      {editor && <EditorToolbar editor={editor} spaceId={spaceId} onFiles={onFiles} notePath={pathRef.current} />}
    </div>
  );
});

export default MobileNoteEditor;
