import { useCallback, useEffect, useRef, useState } from "react";

import { Chat, ChevronLeft, Folder } from "../components/icons";
import Sheet, { SheetHeader } from "../components/Sheet";
import { Button, Pill, Spinner, useToast } from "../components/ui";
import { ApiError, getJson, isNetworkError, message, sendJson } from "../lib/api";
import { dismissTopLayer, useLayerHistory } from "../lib/platform";
import { useSpace } from "../lib/space";
import type { NoteFile, TreeResponse } from "../lib/types";
import { MeetingIndicator } from "../components/Shell";
import { useVoice, useVoiceActions } from "../lib/voiceContext";
import { FolderList } from "./ContentSheets";
import Lightbox from "./Lightbox";
import MobileNoteEditor, { type EditorHandle, type SaveState } from "./MobileNoteEditor";
import NoteMarkdown from "./NoteMarkdown";
import TaskDetailSheet from "../tasks/TaskDetailSheet";
import NoteReferences from "./NoteReferences";

const stemOf = (path: string) => (path.split("/").pop() ?? path).replace(/\.md$/i, "");
const noteTitle = (note: NoteFile) => (typeof note.frontmatter.title === "string" && note.frontmatter.title ? note.frontmatter.title : stemOf(note.path));
const noteTags = (note: NoteFile) => (Array.isArray(note.frontmatter.tags) ? (note.frontmatter.tags as unknown[]).map(String) : []);

/** Where Back goes when the note was opened from a task sheet: the Tasks tab, with that task open again. */
export type NoteReturn = { tab: "tasks"; taskId: number } | { tab: "copilot" };
/** `path: ""` is a Quick note nothing has been written to yet: `quickFolder` is where its file will be created. */
export type NoteEntry = { id: number; path: string; edit: boolean; focusBody?: boolean; returnTo?: NoteReturn; quickFolder?: string };

const SAVE_LABEL: Record<SaveState, string> = {
  saved: "draft · Saved",
  dirty: "draft · Unsaved",
  saving: "draft · Saving…",
  failed: "Save failed",
  offline: "Offline · not saved",
  empty: "Draft · not saved",
};

/**
 * One open note: the published viewer, or (after Edit) the draft editor. Each screen on the stack owns a history entry, so
 * Back leaves the editor or viewer before it leaves the app.
 */
export default function NoteScreen({
  entry,
  active,
  onClose,
  onSetEdit,
  onOpenNote,
  onOpenChat,
  onNewChat,
  onOpenRecording,
  onPath,
  onChanged,
}: {
  entry: NoteEntry;
  active: boolean;
  onClose: () => void;
  onSetEdit: (edit: boolean, focusBody?: boolean) => void;
  onOpenNote: (path: string) => void;
  onOpenChat: (threadId: string) => void;
  onNewChat: (notePath: string, prompt?: string) => void;
  onOpenRecording: (path: string) => void;
  onPath: (path: string) => void;
  onChanged: () => void;
}) {
  const { spaceId } = useSpace();
  const toast = useToast();
  useLayerHistory(true, onClose);
  const quick = entry.path === "";
  const [note, setNote] = useState<NoteFile | null>(() => (entry.path === "" ? { path: "", frontmatter: { state: "draft" }, content: "" } : null));
  // A Quick note's destination, changeable until its first words create the file.
  const [folder, setFolder] = useState(entry.quickFolder ?? "");
  const folderRef = useRef(folder);
  folderRef.current = folder;
  const [picking, setPicking] = useState<TreeResponse | "loading" | null>(null);
  const voice = useVoiceActions();
  const [error, setError] = useState<{ text: string; missing: boolean } | null>(null);
  const [saveState, setSaveState] = useState<SaveState>(entry.path === "" ? "empty" : "saved");
  const [busy, setBusy] = useState<"edit" | "publish" | null>(null);
  const [taskId, setTaskId] = useState<number | null>(null);
  const [image, setImage] = useState<{ src: string; alt: string | null } | null>(null);
  const [editorNonce, setEditorNonce] = useState(0);
  const editor = useRef<EditorHandle>(null);
  // Edit pressed on a viewed note: Back returns to the viewer. A new note opens straight in the editor, so Back leaves.
  const [fromViewer, setFromViewer] = useState(false);

  // A draft opened as a viewer (an inline note link) switches to the editor once, as soon as it has loaded.
  const autoEdited = useRef(false);
  const wantsEdit = useRef(entry.edit);
  wantsEdit.current = entry.edit;
  const load = useCallback(() => {
    if (entry.path === "") return;
    setError(null);
    getJson<NoteFile>(`/api/notes/file?space_id=${spaceId}&path=${encodeURIComponent(entry.path)}`)
      .then((n) => {
        setNote(n);
        if (!autoEdited.current && !wantsEdit.current && n.frontmatter.state === "draft") onSetEdit(true, false);
        autoEdited.current = true;
      })
      .catch((err) => setError({ text: message(err), missing: err instanceof ApiError && err.status === 404 }));
  }, [spaceId, entry.path]);
  useEffect(load, [load]);

  // A recording of this note finished while its viewer was showing: the viewer reads the note again for the transcript.
  const showing = useRef(false);
  const { onResult } = voice;
  useEffect(() => onResult((_id, _result, session) => (showing.current && session.notePath === entry.path ? load() : undefined)), [onResult, load, entry.path]);

  const openPicker = () => {
    setPicking("loading");
    getJson<TreeResponse>(`/api/tree?space_id=${spaceId}`)
      .then(setPicking)
      .catch((err) => {
        setPicking(null);
        toast(message(err), "error");
      });
  };

  const state = note?.frontmatter.state === "draft" ? "draft" : "published";
  const crumbs = entry.path.split("/").slice(0, -1).join(" / ");

  /** PUT /api/notes/file for the state only (the body is saved by the editor). */
  const setState = async (next: "draft" | "published") => {
    const res = await sendJson<NoteFile>("PUT", "/api/notes/file", { space_id: spaceId, path: entry.path, state: next });
    return res;
  };

  /** The editor closes onto the viewer, which shows the note as last edited. */
  const leaveEditor = () => {
    const snap = editor.current?.snapshot();
    if (snap && note) {
      setNote({ ...note, path: snap.path, content: snap.content, frontmatter: { ...note.frontmatter, ...(snap.title.trim() && { title: snap.title.trim() }), tags: snap.tags } });
    }
    setFromViewer(false);
    onSetEdit(false);
    onChanged();
  };
  useLayerHistory(entry.edit && fromViewer, leaveEditor);

  const edit = async () => {
    if (!note) return;
    if (state === "draft") {
      setFromViewer(true);
      return onSetEdit(true, true);
    }
    setBusy("edit");
    try {
      // The same call the desktop makes: the note becomes a draft, then it opens for editing.
      const res = await setState("draft");
      setNote({ ...note, frontmatter: res.frontmatter, content: res.content });
      onChanged();
      setEditorNonce((n) => n + 1);
      setFromViewer(true);
      onSetEdit(true, true);
    } catch (err) {
      toast(isNetworkError(err) ? "Can't reach the server. Try again when you're back online." : message(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const publish = async () => {
    setBusy("publish");
    try {
      await editor.current?.flush();
      const snap = editor.current?.snapshot();
      if (quick && !snap?.path) {
        toast("Write something before publishing");
        return;
      }
      const res = await sendJson<NoteFile>("PUT", "/api/notes/file", { space_id: spaceId, path: snap?.path ?? entry.path, state: "published" });
      setNote(res);
      onChanged();
      setFromViewer(false);
      onSetEdit(false);
      toast("Published");
    } catch (err) {
      toast(isNetworkError(err) ? "Can't reach the server. Your draft is kept." : message(err), "error");
    } finally {
      setBusy(null);
    }
  };

  /** The Back arrow does what Android Back does: close the editor (to the viewer) or the screen. */
  const closeScreen = () => dismissTopLayer();

  const editing = entry.edit && !!note;
  showing.current = !editing;

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-background" hidden={!active} data-testid={editing ? "note-editor" : "note-viewer"}>
      <header className="chrome flex h-14 flex-none items-center gap-1 border-b border-border bg-surface-panel pl-1 pr-2">
        <button type="button" aria-label="Back" onClick={closeScreen} className="flex h-11 w-11 flex-none items-center justify-center text-text-primary">
          <ChevronLeft size={24} />
        </button>
        {editing ? (
          <>
            {quick && (
              <button
                type="button"
                aria-label={`Destination folder: ${folder || "Top level"}`}
                data-testid="quick-folder"
                onClick={openPicker}
                className="flex h-11 max-w-[30%] flex-none items-center gap-1.5 rounded-lg px-2 font-mono text-xs text-text-secondary active:bg-surface-active"
              >
                <Folder size={13} className="flex-none" />
                <span className="truncate">{folder || "Top level"}</span>
              </button>
            )}
            <SavePill state={saveState} onRetry={() => void editor.current?.flush()} />
          </>
        ) : (
          <div className="min-w-0 flex-1">
            {crumbs && <div className="truncate font-mono text-xs text-text-muted">{crumbs}</div>}
            <div className="truncate font-mono text-xs text-text-secondary">{stemOf(entry.path)}.md</div>
          </div>
        )}
        {editing && !quick && <div className="flex-1" />}
        <NoteMeetingIndicator notePath={entry.path} onOpenRecording={onOpenRecording} />
        {note && !quick && (
          <button
            type="button"
            aria-label="Ask Co-Pilot about this note"
            data-testid="note-open-copilot"
            onClick={() => {
              if (editing)
                void editor.current?.flush().then(() => {
                  const path = editor.current?.snapshot().path;
                  if (path) onNewChat(path);
                  else toast("Write something first, then ask Co-Pilot about it");
                });
              else onNewChat(entry.path);
            }}
            className="flex h-11 w-11 flex-none items-center justify-center rounded-xl text-text-secondary active:bg-surface-active"
          >
            <Chat size={20} />
          </button>
        )}
        {note &&
          (editing ? (
            <Button busy={busy === "publish"} onClick={() => void publish()} className="!h-11 flex-none !px-4 !text-sm">
              Publish
            </Button>
          ) : (
            <Button tone="secondary" busy={busy === "edit"} onClick={() => void edit()} className="!h-11 flex-none !px-5 !text-sm">
              Edit
            </Button>
          ))}
      </header>

      {error && (
        <div className="p-4">
          <div role="alert" className="rounded-xl border border-border-light bg-surface-raised p-4">
            <p className="text-[16px] text-text-primary">{error.missing ? "This note isn't here any more" : "Couldn't open this note"}</p>
            <p className="mt-1 break-words font-mono text-xs text-text-muted">{error.text}</p>
            {!error.missing && (
              <button type="button" onClick={load} className="mt-3 h-11 rounded-xl border border-border-light px-4 text-sm font-medium">
                Try again
              </button>
            )}
          </div>
        </div>
      )}
      {!note && !error && (
        <div className="flex flex-1 items-center justify-center text-text-muted">
          <Spinner size={24} />
        </div>
      )}

      {note && editing && (
        <MobileNoteEditor
          key={`${entry.id}-${editorNonce}`}
          ref={editor}
          spaceId={spaceId}
          note={note}
          title={noteTitle(note)}
          focusBody={!!entry.focusBody}
          getFolder={() => folderRef.current}
          onPath={onPath}
          onSaveState={setSaveState}
          onOpenTask={setTaskId}
          onOpenNote={onOpenNote}
          onOpenChat={onOpenChat}
          onNewChat={onNewChat}
        />
      )}

      {note && !editing && (
        <div className="scroll-y min-h-0 flex-1 px-4 pb-24 pt-4" data-testid="viewer-scroll">
          <h1 className="text-[22px] font-semibold leading-7 text-text-primary" data-testid="viewer-title">
            {noteTitle(note)}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {state === "draft" && <Pill tone="accent">draft</Pill>}
            {noteTags(note).map((t) => (
              <span key={t} className="inline-flex h-[26px] items-center rounded-full border border-border-light px-2.5 font-mono text-xs text-text-secondary">
                #{t}
              </span>
            ))}
          </div>
          <div className="mt-4">
            <NoteReferences key={`${entry.id}:${entry.path}`} notePath={entry.path} onOpenTask={setTaskId} onOpenNote={onOpenNote} onOpenChat={onOpenChat} onNewChat={onNewChat} onChanged={onChanged} refreshKey={note.content.length} />
          </div>
          <div className="mt-5">
            <NoteMarkdown content={note.content} handlers={{ onOpenTask: setTaskId, onOpenNote, onOpenImage: (src, alt) => setImage({ src, alt }) }} />
          </div>
        </div>
      )}

      {taskId !== null && (
        <TaskDetailSheet
          taskId={taskId}
          onClose={() => setTaskId(null)}
          onOpenNote={(path) => {
            setTaskId(null);
            if (path !== entry.path) onOpenNote(path);
          }}
        />
      )}
      {picking && (
        <Sheet
          full
          label="Choose folder"
          onClose={() => setPicking(null)}
          header={<SheetHeader title="Choose folder" kind="Destination" path={folder || "Top level"} />}
          footer={
            <Button className="w-full" onClick={() => dismissTopLayer()}>
              Use {folder ? folder.split("/").pop() : "Top level"}
            </Button>
          }
        >
          <div className="border-t border-border">
            {picking === "loading" ? (
              <div className="flex justify-center p-8 text-text-muted">
                <Spinner size={22} />
              </div>
            ) : (
              <FolderList root={picking.content} value={folder} onPick={setFolder} />
            )}
          </div>
        </Sheet>
      )}
      {image && <Lightbox src={image.src} alt={image.alt} onClose={() => setImage(null)} />}
    </div>
  );
}

/** The meeting icon left of the Co-Pilot button while a meeting is recorded: on another note it jumps to the meeting note, on the meeting note it opens its line. */
function NoteMeetingIndicator({ notePath, onOpenRecording }: { notePath: string; onOpenRecording: (path: string) => void }) {
  const voice = useVoice();
  if (voice.status === "idle" || !voice.session) return null;
  const here = voice.session.notePath === notePath;
  const target = voice.session.notePath;
  return <MeetingIndicator status={voice.status} label={here ? "Meeting in progress. Show controls" : "Meeting in progress. Go to the meeting note"} testId="note-meeting-indicator" onClick={() => (here ? voice.requestReveal() : onOpenRecording(target))} />;
}

function SavePill({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  const failed = state === "failed" || state === "offline";
  const color = failed ? "#EF6461" : state === "saved" ? "#97A5AE" : "#F2B544";
  return (
    <div className="flex min-w-0 flex-1 items-center" role="status" aria-live="polite" data-testid="save-state" data-state={state}>
      <span className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 font-mono text-xs" style={{ color, borderColor: failed ? "rgba(239,100,97,0.5)" : "#2F3E48" }}>
        {SAVE_LABEL[state]}
        {state === "failed" && (
          <button type="button" onClick={onRetry} className="-my-2 h-11 px-1 font-semibold text-accent underline">
            Retry
          </button>
        )}
      </span>
    </div>
  );
}
