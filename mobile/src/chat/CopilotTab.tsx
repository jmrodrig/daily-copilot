import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { ArrowDown, Camera, ChevronDown, Clock, Close, Image as ImageIcon, Paperclip, Pdf, Plus, Send, Stop, Warning, Wrench, AshlarMark, Check, ExternalLink } from "../components/icons";
import { Spinner, useToast } from "../components/ui";
import { ApiError, message } from "../lib/api";
import {
  applyProposedEdit,
  bareModel,
  contextOfThread,
  describeToolCall,
  fetchChatHistory,
  fetchModels,
  fetchPrompts,
  formatSize,
  historyContent,
  isConflict,
  isImageAttachment,
  MODES,
  EFFORTS,
  mergeThreads,
  newThreadId,
  NO_PROGRESS,
  noteStem,
  normalizeLinkedPath,
  notifyChatHistoryUpdated,
  progressWith,
  sanitizeThread,
  saveChatHistory,
  sortThreads,
  storedEffort,
  storedMode,
  storedModel,
  streamChat,
  threadTitle,
  updateThreadLinks,
  uploadChatFile,
  useChatHistoryUpdated,
  usedPrompt,
  type AccessMode,
  type ChatAttachment,
  type ChatEntry,
  type ChatThread,
  type Edit,
  type EditStatus,
  type Effort,
  type LiveProgress,
  type SavedPrompt,
} from "../lib/chatApi";
import { useConnection } from "../lib/connection";
import { apiUrl, useLayerHistory } from "../lib/platform";
import { useSpace } from "../lib/space";
import Lightbox from "../notes/Lightbox";
import NoteMarkdown from "../notes/NoteMarkdown";
import TaskDetailSheet from "../tasks/TaskDetailSheet";
import { NotePickerSheet } from "../tasks/TaskPicker";
import ChatHistorySheet from "./ChatHistorySheet";
import { AccessModeSheet, EffortSheet, ModelSheet } from "./ChatSettingsSheets";
import ProposedEditCard from "./ProposedEditCard";
import SlashPromptMenu from "./SlashPromptMenu";

/** What App asks of the chat: open a conversation (from a note's References), or start a new one linked to a note. */
export type ChatCommand = ({ kind: "open"; threadId: string } | { kind: "new"; notePath: string; prompt?: string }) & { n: number };

type History = { threads: ChatThread[]; activeId: string | null };
type Pending = { id: string; file: File; progress: number; status: "uploading" | "done" | "failed"; attachment?: ChatAttachment; error?: string; abort: AbortController; preview?: string };
type Sheet = "history" | "mode" | "model" | "effort" | "context" | null;

const CAUTION = "#F59E4B";
const NEAR_BOTTOM = 48;
const MAX_INPUT = 140;
const SAVE_DELAY = 700;
const ASSET_ACCEPT = "application/pdf,text/*,image/*";

/** The Co-Pilot tab: streaming chat over the same conversations the desktop keeps. Always mounted (hidden when another tab is up) so a stream survives switching tabs. */
export default function CopilotTab({
  hidden,
  command,
  lastNotePath,
  onOpenNote,
  onNoteWritten,
}: {
  hidden: boolean;
  command: ChatCommand | null;
  lastNotePath: string | null;
  onOpenNote: (path: string) => void;
  onNoteWritten: (path: string) => void;
}) {
  const { spaceId } = useSpace();
  const toast = useToast();
  const connection = useConnection();
  const online = connection !== "offline";

  // ---- Conversations ---------------------------------------------------------------------------------------------------
  const [history, setHistory] = useState<History>({ threads: [], activeId: null });
  const historyRef = useRef(history);
  const [loaded, setLoaded] = useState(false);
  const loadedRef = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const dirty = useRef(false);
  const saving = useRef(false);
  const again = useRef(false);
  const lastSaved = useRef("");
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  const [pendingLinked, setPendingLinked] = useState<string[]>([]);
  // Set once the user (or a command from elsewhere) has chosen the context, so the first load never overrides it.
  const contextTouchedRef = useRef(false);

  const snapshot = (h: History) => JSON.stringify({ t: h.threads, a: h.activeId });

  const flush = useCallback(async () => {
    clearTimeout(saveTimer.current);
    if (!loadedRef.current || !dirty.current) return;
    if (saving.current) {
      again.current = true;
      return;
    }
    const h = historyRef.current;
    const snap = snapshot(h);
    if (snap === lastSaved.current) {
      dirty.current = false;
      return;
    }
    saving.current = true;
    try {
      await saveChatHistory(spaceId, h.threads, h.activeId);
      lastSaved.current = snap;
      if (snapshot(historyRef.current) === snap) dirty.current = false;
      notifyChatHistoryUpdated();
    } catch {
      // Not saved: it goes again on the next change, or when the app is next shown.
    } finally {
      saving.current = false;
      if (again.current) {
        again.current = false;
        void flush();
      }
    }
  }, [spaceId]);

  /** Every change to the conversations goes through here: the new state is visible to the next handler at once, and saved (now, or shortly). */
  const mutate = useCallback(
    (fn: (h: History) => History, immediate = false) => {
      const next = fn(historyRef.current);
      historyRef.current = next;
      setHistory(next);
      dirty.current = true;
      clearTimeout(saveTimer.current);
      if (immediate) void flush();
      else saveTimer.current = setTimeout(() => void flush(), SAVE_DELAY);
    },
    [flush],
  );

  /** Catches up with the server: its threads are merged in (the newer of each wins); the first time also opens the conversation last open. */
  const pull = useCallback(async (): Promise<boolean> => {
    try {
      const data = await fetchChatHistory(spaceId);
      const remote = sortThreads((data.threads || []).map(sanitizeThread));
      const prev = historyRef.current;
      const first = !loadedRef.current;
      const threads = first ? remote : mergeThreads(prev.threads, remote);
      const activeId = prev.activeId && threads.some((t) => t.id === prev.activeId) ? prev.activeId : first && data.active_id && threads.some((t) => t.id === data.active_id) ? data.active_id : null;
      const next = { threads, activeId };
      if (first) lastSaved.current = JSON.stringify({ t: remote, a: data.active_id ?? null });
      historyRef.current = next;
      setHistory(next);
      if (first && activeId && !contextTouchedRef.current) setContextNote(contextOfThread(threads.find((t) => t.id === activeId)));
      loadedRef.current = true;
      setLoaded(true);
      setLoadError(null);
      return true;
    } catch (err) {
      if (!loadedRef.current) setLoadError(message(err));
      return false;
    }
  }, [spaceId]);

  useEffect(() => {
    void pull();
    const onVisible = () => {
      if (document.visibilityState === "visible") void pull();
      else void flush();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pagehide", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", onVisible);
      void flush();
    };
  }, [pull, flush]);
  // Coming back to the tab catches up with what the desktop did meanwhile.
  useEffect(() => {
    if (!hidden && loadedRef.current) void pull();
  }, [hidden, pull]);

  const ensureLoaded = async () => loadedRef.current || (await pull());

  const active = history.threads.find((t) => t.id === history.activeId) ?? null;
  const entries = active?.entries ?? [];

  // ---- Settings and prompts ---------------------------------------------------------------------------------------------
  const [mode, setMode] = useState<AccessMode>(storedMode);
  const [model, setModel] = useState<string | null>(storedModel);
  const [effort, setEffort] = useState<Effort>(storedEffort);
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  useEffect(() => {
    let live = true;
    fetchModels()
      .then((list) => live && setDefaultModel(list[0] ? bareModel(list[0]) : null))
      .catch(() => {});
    fetchPrompts(spaceId)
      .then((list) => live && setPrompts(Array.isArray(list) ? list : []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [spaceId]);

  // ---- Context ---------------------------------------------------------------------------------------------------------
  const [contextNote, setContextNote] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [taskId, setTaskId] = useState<number | null>(null);
  const [image, setImage] = useState<{ src: string; alt: string | null } | null>(null);

  // ---- Composer --------------------------------------------------------------------------------------------------------
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<Pending[]>([]);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const [attachOpen, setAttachOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const libraryInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  useLayerHistory(attachOpen, () => setAttachOpen(false));

  const growInput = () => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_INPUT)}px`;
  };
  useLayoutEffect(growInput, [input]);

  const slash = /^\/[a-z0-9_-]*$/i.test(input) ? input.toLowerCase() : null;
  const slashMatches = useMemo(() => (slash === null ? [] : prompts.filter((p) => p.command.toLowerCase().startsWith(slash))), [slash, prompts]);
  const menuOpen = slash !== null && !menuDismissed && slashMatches.length > 0;
  useEffect(() => setMenuIndex(0), [slash]);

  const pickCommand = (p: SavedPrompt) => {
    setInput(`${p.command} `);
    setMenuDismissed(true);
    area.current?.focus();
  };

  // ---- Attachments -----------------------------------------------------------------------------------------------------
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(
    () => () => {
      for (const p of pendingRef.current) {
        p.abort.abort();
        if (p.preview) URL.revokeObjectURL(p.preview);
      }
    },
    [],
  );

  const startUpload = useCallback(
    async (item: Pending) => {
      const abort = new AbortController();
      setPending((all) => all.map((p) => (p.id === item.id ? { ...p, status: "uploading", progress: 0, error: undefined, abort } : p)));
      try {
        const attachment = await uploadChatFile(spaceId, item.file, {
          signal: abort.signal,
          onProgress: (f) => setPending((all) => all.map((p) => (p.id === item.id ? { ...p, progress: f } : p))),
        });
        setPending((all) => all.map((p) => (p.id === item.id ? { ...p, status: "done", progress: 1, attachment } : p)));
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        setPending((all) => all.map((p) => (p.id === item.id ? { ...p, status: "failed", error: err instanceof ApiError ? err.message : "Couldn't reach the server" } : p)));
      }
    },
    [spaceId],
  );

  const attachFiles = (files: FileList | File[] | null) => {
    if (!files) return;
    for (const file of Array.from(files)) {
      const item: Pending = {
        id: newThreadId(),
        file,
        progress: 0,
        status: "uploading",
        abort: new AbortController(),
        preview: /^image\//i.test(file.type) ? URL.createObjectURL(file) : undefined,
      };
      setPending((all) => [...all, item]);
      void startUpload(item);
    }
  };
  const removePending = (id: string) => {
    const item = pendingRef.current.find((p) => p.id === id);
    item?.abort.abort();
    if (item?.preview) URL.revokeObjectURL(item.preview);
    setPending((all) => all.filter((p) => p.id !== id));
  };

  // ---- Feed scrolling --------------------------------------------------------------------------------------------------
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const lastTop = useRef(0);
  const [showJump, setShowJump] = useState(false);
  const onFeedScroll = () => {
    const el = feed.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    // Scrolling up stops the follow; reaching the end again resumes it.
    if (near) follow.current = true;
    else if (el.scrollTop < lastTop.current - 2) follow.current = false;
    lastTop.current = el.scrollTop;
    setShowJump(!near);
  };
  const toBottom = () => {
    const el = feed.current;
    if (!el) return;
    follow.current = true;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
    setShowJump(false);
  };

  // ---- Sending ---------------------------------------------------------------------------------------------------------
  const [sending, setSending] = useState<string | null>(null);
  const sendingRef = useRef<string | null>(null);
  // A question to send as soon as the new conversation (linked note, context, text) has been put in place.
  const [autoSend, setAutoSend] = useState<string | null>(null);
  const [live, setLive] = useState<LiveProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    if (follow.current && feed.current) {
      feed.current.scrollTop = feed.current.scrollHeight;
      lastTop.current = feed.current.scrollTop;
    }
  }, [entries.length, live, sending, history.activeId, loaded, error]);
  // A hidden tab loses its scroll position: coming back shows the end again (or where you were).
  const savedTop = useRef(0);
  useLayoutEffect(() => {
    if (hidden) {
      savedTop.current = lastTop.current;
      return;
    }
    const el = feed.current;
    if (!el) return;
    el.scrollTop = follow.current ? el.scrollHeight : savedTop.current;
    lastTop.current = el.scrollTop;
  }, [hidden]);
  useEffect(toBottom, [history.activeId]);

  const contextHint = contextNote ? `the note ${contextNote}` : null;

  const updateThread = (id: string, update: (e: ChatEntry[]) => ChatEntry[], immediate = true, patch: Partial<ChatThread> = {}) => {
    mutate((h) => {
      const thread = h.threads.find((t) => t.id === id);
      if (!thread) return h;
      const next = update(thread.entries);
      if (next.length === 0) return { threads: h.threads.filter((t) => t.id !== id), activeId: h.activeId === id ? null : h.activeId };
      // A title the user renamed stays; an automatic one follows the first question.
      const auto = thread.title === threadTitle(thread.entries);
      const changed = { ...thread, title: auto ? threadTitle(next) : thread.title, updatedAt: Date.now(), entries: next, ...patch };
      return { ...h, threads: sortThreads(h.threads.map((t) => (t.id === id ? changed : t))) };
    }, immediate);
  };

  const startThread = (first: ChatEntry[], linkedNotes: string[]): string => {
    const now = Date.now();
    const thread: ChatThread = {
      id: newThreadId(),
      title: threadTitle(first),
      createdAt: now,
      updatedAt: now,
      entries: first,
      ...(linkedNotes.length > 0 && { linkedNotes }),
      ...(contextNote ? { contextNote: normalizeLinkedPath(contextNote) } : {}),
    };
    mutate((h) => ({ threads: sortThreads([thread, ...h.threads]), activeId: thread.id }), true);
    setPendingLinked([]);
    return thread.id;
  };

  const sendTurn = async (rawText: string, attachments: ChatAttachment[]) => {
    const text = rawText.trim();
    if ((!text && !attachments.length) || sendingRef.current) return;
    if (!(await ensureLoaded())) {
      setError("Couldn't load your conversations, so nothing was sent. Check the connection and try again.");
      return;
    }
    const question: ChatEntry = { role: "user", content: text, prompt: usedPrompt(text, prompts), context: contextHint, attachments };
    const h = historyRef.current;
    const current = h.threads.find((t) => t.id === h.activeId);
    const before = current?.entries ?? [];
    const next = [...before, question];
    const threadId = current ? current.id : startThread(next, pendingLinked);
    if (current) updateThread(threadId, () => next, true, { contextNote: contextNote ? normalizeLinkedPath(contextNote) : null });

    const restore = { text: rawText, pending: pendingRef.current };
    setInput("");
    setPending([]);
    setMenuDismissed(false);
    setError(null);
    sendingRef.current = threadId;
    setSending(threadId);
    setLive(NO_PROGRESS);
    toBottom();

    const controller = new AbortController();
    abortRef.current = controller;
    const turnMode = mode;
    let latest: LiveProgress = NO_PROGRESS;
    let frame = 0;
    const toolArgs = new Map<string, Record<string, unknown>>();
    try {
      const body = await streamChat(
        {
          messages: next.map((entry) => ({ role: entry.role, content: historyContent(entry), attachments: entry.role === "user" ? (entry.attachments ?? []) : [] })),
          access_mode: turnMode,
          space_id: spaceId,
          note_path: contextNote,
          model: model ?? undefined,
          effort,
        },
        (event) => {
          if (event.type === "tool_start" && event.arguments) toolArgs.set(event.id, event.arguments);
          if (event.type === "tool_end" && event.name === "write_note" && event.ok && turnMode === "write_directly") {
            const p = toolArgs.get(event.id)?.path;
            if (typeof p === "string") onNoteWritten(p);
          }
          latest = progressWith(latest, event);
          // Deltas can arrive faster than the screen draws: one render per frame.
          if (!frame) {
            frame = requestAnimationFrame(() => {
              frame = 0;
              setLive(latest);
            });
          }
        },
        controller.signal,
      );
      for (const p of body.written_paths ?? []) onNoteWritten(p);
      updateThread(threadId, (prev) => [
        ...prev,
        {
          role: "assistant",
          content: body.reply,
          edits: (body.proposed_edits ?? []).map((edit) => ({ ...edit, status: { state: "pending" } })),
          ...((body.proposed_checkins?.length ?? 0) > 0 ? { checkins: body.proposed_checkins!.map((c) => ({ ...(c as object), status: { state: "pending" } })) } : {}),
          written: body.written_paths ?? [],
          toolCalls: body.tool_calls ?? [],
        },
      ]);
    } catch (err) {
      if ((err as Error)?.name === "AbortError") {
        // Stopped on purpose: what streamed so far stays; with nothing yet, the question stays for another try.
        if (latest.streamingText.trim() || latest.tools.length) {
          updateThread(threadId, (prev) => [
            ...prev,
            { role: "assistant", content: latest.streamingText, edits: [], written: [], toolCalls: latest.tools.map((t) => ({ name: t.name, arguments: t.arguments, ok: t.status !== "error" })) },
          ]);
        }
      } else {
        // The question goes back to the composer, so a retry doesn't leave two questions in a row.
        updateThread(threadId, () => before);
        setInput(restore.text);
        setPending(restore.pending);
        setError(message(err));
      }
    } finally {
      cancelAnimationFrame(frame);
      if (abortRef.current === controller) abortRef.current = null;
      sendingRef.current = null;
      setSending(null);
      setLive(null);
    }
  };

  useEffect(() => {
    if (autoSend === null || input !== autoSend || sendingRef.current) return;
    setAutoSend(null);
    void sendTurn(autoSend, []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSend, input]);

  const stop = () => abortRef.current?.abort();
  useEffect(() => () => abortRef.current?.abort(), []);

  const uploading = pending.some((p) => p.status === "uploading");
  const failedUploads = pending.some((p) => p.status === "failed");
  const canSend = online && !sending && !uploading && !failedUploads && (input.trim().length > 0 || pending.length > 0);
  const send = () => {
    if (!canSend) return;
    void sendTurn(input, pending.flatMap((p) => (p.attachment ? [p.attachment] : [])));
  };

  // ---- Edits -----------------------------------------------------------------------------------------------------------
  const setEditStatus = (threadId: string, index: number, path: string, status: EditStatus) =>
    updateThread(threadId, (prev) => prev.map((entry, i) => (i === index && entry.role === "assistant" ? { ...entry, edits: (entry.edits ?? []).map((e) => (e.path === path ? { ...e, status } : e)) } : entry)), status.state !== "applying");

  const approve = async (threadId: string, index: number, edit: Edit) => {
    setEditStatus(threadId, index, edit.path, { state: "applying" });
    try {
      await applyProposedEdit(spaceId, edit);
      setEditStatus(threadId, index, edit.path, { state: "applied" });
      onNoteWritten(edit.path);
    } catch (err) {
      setEditStatus(threadId, index, edit.path, { state: "error", message: message(err), conflict: isConflict(err) });
    }
  };

  // ---- Conversations: new, open, rename, link, delete -----------------------------------------------------------------
  /** The user's own change of context (picker, suggestion, clear): kept on the open conversation so a reload restores it. */
  const changeContext = (path: string | null) => {
    contextTouchedRef.current = true;
    setContextNote(path);
    const id = historyRef.current.activeId;
    if (id && historyRef.current.threads.some((t) => t.id === id)) {
      const saved = path ? normalizeLinkedPath(path) : null;
      mutate((h) => ({ ...h, threads: h.threads.map((t) => (t.id === id ? { ...t, contextNote: saved } : t)) }), true);
    }
  };

  const newChat = (linked: string[] = [], context: string | null = null) => {
    contextTouchedRef.current = true;
    mutate((h) => ({ ...h, activeId: null }), true);
    setPendingLinked(linked);
    setContextNote(context);
    setError(null);
    setInput("");
  };
  const openThread = (id: string) => {
    const thread = historyRef.current.threads.find((t) => t.id === id);
    if (!thread) return;
    mutate((h) => ({ ...h, activeId: id }), true);
    setPendingLinked([]);
    contextTouchedRef.current = true;
    const links = thread.linkedNotes ?? [];
    setContextNote(thread.contextNote !== undefined ? (thread.contextNote ? normalizeLinkedPath(thread.contextNote) : null) : lastNotePath && links.includes(lastNotePath) ? lastNotePath : contextOfThread(thread));
    setError(null);
  };

  const handled = useRef(0);
  useEffect(() => {
    if (!command || command.n === handled.current) return;
    handled.current = command.n;
    contextTouchedRef.current = true;
    void (async () => {
      const ok = await ensureLoaded();
      if (!ok) {
        setError("Couldn't load your conversations. Check the connection and try again.");
        return;
      }
      if (command.kind === "new") {
        newChat([normalizeLinkedPath(command.notePath)], command.notePath);
        // A shortcut from a note's widget (Summarize, Action items…) asks its question straight away.
        if (command.prompt) {
          setInput(command.prompt);
          setAutoSend(command.prompt);
        }
      }
      else {
        if (!historyRef.current.threads.some((t) => t.id === command.threadId)) await pull();
        openThread(command.threadId);
      }
      requestAnimationFrame(() => (command.kind === "new" ? area.current?.focus({ preventScroll: true }) : undefined));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [command]);

  const renameThread = (id: string, title: string) => mutate((h) => ({ ...h, threads: sortThreads(h.threads.map((t) => (t.id === id ? { ...t, title, updatedAt: Date.now() } : t))) }), true);
  const deleteThread = (id: string) => mutate((h) => ({ threads: h.threads.filter((t) => t.id !== id), activeId: h.activeId === id ? null : h.activeId }), true);
  const linkThread = async (id: string, paths: string[]) => {
    const clean = paths.map(normalizeLinkedPath);
    mutate((h) => ({ ...h, threads: sortThreads(h.threads.map((t) => (t.id === id ? { ...t, linkedNotes: clean, updatedAt: Date.now() } : t))) }), true);
    try {
      // The thread must be on the server before its links can be changed there.
      await flush();
      await updateThreadLinks(spaceId, id, clean);
      await pull();
      notifyChatHistoryUpdated();
      toast(clean.length ? `Linked ${clean.length} note${clean.length === 1 ? "" : "s"}` : "Links removed");
    } catch (err) {
      toast(message(err), "error");
      void pull();
    }
  };

  // The chat's own list refreshes when another part of the app (or the desktop, on return) changes the history.
  useChatHistoryUpdated(() => {
    if (!saving.current && !dirty.current && loadedRef.current) void pull();
  });

  // ---- Render ----------------------------------------------------------------------------------------------------------
  const modeLabel = MODES.find((m) => m.value === mode)?.label ?? "Ask first";
  const effortLabel = EFFORTS.find((e) => e.value === effort)?.label ?? "Auto";
  const modelLabel = model ?? defaultModel ?? "Default model";
  const caution = mode === "write_directly";
  const liveHere = sending !== null && sending === history.activeId;
  const empty = loaded && entries.length === 0 && !liveHere;
  const starters = prompts.slice(0, 4);
  const suggestion = !contextNote && lastNotePath ? lastNotePath : null;

  const handlers = { onOpenTask: setTaskId, onOpenNote, onOpenImage: (src: string, alt: string | null) => setImage({ src, alt }) };

  return (
    <div hidden={hidden} className="flex min-h-0 flex-1 flex-col" data-testid="copilot-tab" aria-label="Co-Pilot">
      {/* Context, history, new chat. Access mode, model and effort sit under the message box. */}
      <div className="chrome flex-none border-b border-border bg-background px-3 py-1.5">
        <div className="flex items-center gap-1.5">
          <div className="flex h-9 min-w-0 flex-1 items-center rounded-[10px] border border-border-strong bg-accent/10">
            <button type="button" aria-label={contextNote ? `Context: ${noteStem(contextNote)}. Change` : "Choose a note for context"} onClick={() => setSheet("context")} className={`flex h-9 min-w-0 flex-1 items-center gap-2 pl-3 text-left ${contextNote ? "pr-1" : "pr-3"}`} data-testid="context-pill">
              {contextNote && <span className="flex-none font-mono text-xs text-text-muted">Context:</span>}
              <span className={`min-w-0 flex-1 truncate text-sm ${contextNote ? "font-medium text-text-primary" : "text-text-muted"}`}>{contextNote ? noteStem(contextNote) : "No note context"}</span>
              {!contextNote && <ChevronDown size={16} className="flex-none text-text-muted" />}
            </button>
            {contextNote && (
              <>
                <button type="button" aria-label={`Open ${noteStem(contextNote)}`} data-testid="open-context-note" onClick={() => onOpenNote(contextNote)} className="flex h-9 w-8 flex-none items-center justify-center text-text-muted active:text-text-primary">
                  <ExternalLink size={16} />
                </button>
                <button type="button" aria-label="Clear note context" onClick={() => changeContext(null)} className="flex h-9 w-8 flex-none items-center justify-center text-text-muted active:text-text-primary">
                  <Close size={16} />
                </button>
              </>
            )}
          </div>
          <button type="button" aria-label="Chat history" aria-haspopup="dialog" onClick={() => setSheet("history")} className="flex h-9 w-9 flex-none items-center justify-center rounded-xl text-text-secondary active:bg-surface-active">
            <Clock size={19} />
          </button>
          <button type="button" aria-label="New chat" onClick={() => newChat()} className="flex h-9 w-9 flex-none items-center justify-center rounded-xl text-text-secondary active:bg-surface-active">
            <Plus size={19} />
          </button>
        </div>
      </div>

      {/* The conversation. */}
      <div className="relative min-h-0 flex-1">
        <div ref={feed} onScroll={onFeedScroll} onPointerDown={() => setMenuDismissed(true)} className="scroll-y absolute inset-0 overscroll-y-contain px-4 pb-3 pt-3 [overflow-anchor:none]" data-testid="chat-feed" aria-live="off">
          {!loaded && !loadError && (
            <div className="flex justify-center p-8 text-text-muted">
              <Spinner size={22} />
            </div>
          )}
          {loadError && !loaded && (
            <div role="alert" className="rounded-xl border border-border-light bg-surface-raised p-4">
              <p className="text-[16px] text-text-primary">Couldn't load your conversations</p>
              <p className="mt-1 break-words font-mono text-xs text-text-muted">{loadError}</p>
              <button type="button" onClick={() => void pull()} className="mt-3 h-11 rounded-xl border border-border-light px-4 text-sm font-medium">
                Try again
              </button>
            </div>
          )}

          {empty && (
            <div className="flex flex-col items-center pb-2 pt-8 text-center" data-testid="chat-empty">
              <AshlarMark size={56} />
              <h1 className="mt-4 text-[20px] font-semibold leading-[26px] text-text-primary">Ask Co-Pilot</h1>
              <p className="mt-1 max-w-[300px] text-[16px] leading-6 text-text-secondary">Search your notes and tasks, prep a meeting, or have an edit proposed for you to approve.</p>
              {starters.length > 0 && (
                <div className="mt-6 flex w-full flex-col gap-2 text-left" role="group" aria-label="Saved prompts">
                  <span className="px-1 text-xs font-semibold tracking-[0.06em] text-text-muted">TRY A SAVED PROMPT</span>
                  {starters.map((p) => (
                    <button key={p.id} type="button" onClick={() => pickCommand(p)} className="flex min-h-[56px] flex-col items-start justify-center gap-0.5 rounded-xl border border-border-light bg-surface-raised px-3 py-1.5 text-left active:bg-surface-active">
                      <span className="font-mono text-sm font-medium text-accent-soft">{p.command}</span>
                      <span className="truncate text-sm text-text-secondary">{p.description || p.instruction.replace(/\s+/g, " ")}</span>
                    </button>
                  ))}
                </div>
              )}
              {suggestion && (
                <button type="button" onClick={() => changeContext(suggestion)} className="mt-4 flex min-h-11 max-w-full items-center gap-2 rounded-full border border-border-strong px-4 text-sm text-text-secondary active:bg-surface-active" data-testid="context-suggestion">
                  <span className="truncate">
                    Use <span className="font-medium text-text-primary">{noteStem(suggestion)}</span> as context
                  </span>
                </button>
              )}
            </div>
          )}

          {entries.map((entry, i) => (
            <EntryView key={i} entry={entry} handlers={handlers} onOpenNote={onOpenNote} onImage={(src, alt) => setImage({ src, alt })} onApprove={(edit) => void approve(active!.id, i, edit)} onReject={(edit) => setEditStatus(active!.id, i, edit.path, { state: "rejected" })} />
          ))}
          {liveHere && live && <LiveView live={live} handlers={handlers} />}
          {error && (
            <div role="alert" className="mb-3 flex items-start gap-2 rounded-xl border border-danger/50 bg-danger/10 p-3 text-sm text-danger">
              <Warning size={16} className="mt-0.5 flex-none" />
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <button type="button" aria-label="Dismiss error" onClick={() => setError(null)} className="-m-2 flex h-11 w-11 flex-none items-center justify-center">
                <Close size={14} />
              </button>
            </div>
          )}
        </div>
        {showJump && (
          <button type="button" aria-label="Jump to latest" onClick={toBottom} className="absolute bottom-3 right-4 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-border-strong bg-surface-active text-text-primary shadow-lg">
            <ArrowDown size={20} />
          </button>
        )}
      </div>

      {/* The composer. */}
      <div className="chrome relative flex-none border-t border-border bg-surface-panel" data-testid="composer">
        {menuOpen && <SlashPromptMenu prompts={slashMatches} total={prompts.length} active={Math.min(menuIndex, slashMatches.length - 1)} onPick={pickCommand} />}
        {!online && (
          <p role="status" data-testid="offline-hint" className="px-4 pt-2 font-mono text-xs text-danger">
            Offline · Co-Pilot can't answer until you're back online.
          </p>
        )}
        {pending.length > 0 && (
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto px-3 pt-2" aria-label="Attachments">
            {pending.map((p) => (
              <PendingChip key={p.id} item={p} onRemove={() => removePending(p.id)} onRetry={() => void startUpload(p)} />
            ))}
          </div>
        )}
        <div className="flex items-end gap-1.5 px-3 pb-1.5 pt-2">
          <div className="relative flex-none">
            <button type="button" aria-label="Attach documents, pictures or media" aria-haspopup="menu" aria-expanded={attachOpen} onClick={() => setAttachOpen((v) => !v)} className="flex h-9 w-9 items-center justify-center rounded-[10px] border border-border-light bg-surface-raised text-text-secondary">
              <Paperclip size={18} />
            </button>
            {attachOpen && (
              <>
                <button type="button" aria-label="Close attach menu" className="fixed inset-0 z-20 cursor-default" onClick={() => setAttachOpen(false)} />
                <div role="menu" aria-label="Attach" className="absolute bottom-full left-0 z-30 mb-2 w-[220px] overflow-hidden rounded-xl border border-border-strong bg-surface-active shadow-2xl">
                  {(
                    [
                      ["Take photo", <Camera size={20} key="c" />, cameraInput],
                      ["Photo library", <ImageIcon size={20} key="i" />, libraryInput],
                      ["Attach file / PDF", <Pdf size={20} key="p" />, fileInput],
                    ] as const
                  ).map(([label, icon, ref]) => (
                    <button
                      key={label}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAttachOpen(false);
                        ref.current?.click();
                      }}
                      className="flex h-12 w-full items-center gap-3 px-3 text-left text-[15px] text-text-primary active:bg-surface-hover"
                    >
                      <span className="text-text-muted">{icon}</span>
                      {label}
                    </button>
                  ))}
                </div>
              </>
            )}
            <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden data-testid="attach-camera" onChange={(e) => { attachFiles(e.target.files); e.target.value = ""; }} />
            <input ref={libraryInput} type="file" accept="image/*" multiple hidden data-testid="attach-library" onChange={(e) => { attachFiles(e.target.files); e.target.value = ""; }} />
            <input ref={fileInput} type="file" accept={ASSET_ACCEPT} multiple hidden data-testid="attach-file" onChange={(e) => { attachFiles(e.target.files); e.target.value = ""; }} />
          </div>
          <textarea
            ref={area}
            value={input}
            rows={1}
            aria-label="Message Co-Pilot"
            placeholder="Ask Co-Pilot or type /"
            enterKeyHint="enter"
            autoCapitalize="sentences"
            onChange={(e) => {
              setInput(e.target.value);
              if (!e.target.value.startsWith("/")) setMenuDismissed(false);
            }}
            onKeyDown={(e) => {
              if (menuOpen) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMenuIndex((i) => (i + 1) % slashMatches.length);
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMenuIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
                } else if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  pickCommand(slashMatches[Math.min(menuIndex, slashMatches.length - 1)]);
                } else if (e.key === "Escape") {
                  setMenuDismissed(true);
                }
                return;
              }
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                send();
              }
            }}
            className="block max-h-[140px] min-h-[36px] min-w-0 flex-1 resize-none rounded-[10px] border bg-surface-raised px-3 py-[6px] !leading-[22px] text-text-primary placeholder:text-text-muted"
            style={{ borderColor: slash !== null ? "#34434D" : "#2F3E48", fontFamily: slash !== null ? '"IBM Plex Mono", monospace' : undefined, color: slash !== null ? "#F6C96A" : undefined }}
          />
          {sending ? (
            <button type="button" aria-label="Stop" onClick={stop} className="flex h-9 w-9 flex-none items-center justify-center rounded-[10px] border border-border-strong bg-surface-active text-text-primary">
              <Stop size={18} />
            </button>
          ) : (
            <button type="button" aria-label="Send" disabled={!canSend} onClick={send} className={`flex h-9 w-9 flex-none items-center justify-center rounded-[10px] ${canSend ? "bg-accent text-text-onAccent" : "border border-border-light bg-surface-active text-text-muted"}`}>
              <Send size={18} />
            </button>
          )}
        </div>
        <div className="flex gap-1.5 px-3 pb-2" role="group" aria-label="Chat settings">
          <button
            type="button"
            aria-label={`Access mode: ${modeLabel}`}
            aria-haspopup="dialog"
            data-testid="mode-button"
            onClick={() => setSheet("mode")}
            className="flex h-8 flex-none items-center gap-1 rounded-lg border px-2 text-xs font-medium"
            style={caution ? { color: CAUTION, borderColor: CAUTION, background: "rgba(245,158,75,0.12)" } : { color: "#F6C96A", borderColor: "#F2B544", background: "rgba(242,181,68,0.12)" }}
          >
            {caution && <Warning size={12} />}
            {modeLabel}
          </button>
          <button type="button" aria-label={`Model: ${modelLabel}`} aria-haspopup="dialog" data-testid="model-button" onClick={() => setSheet("model")} className="flex h-8 min-w-0 flex-1 items-center gap-1 rounded-lg border border-border-light bg-surface-raised px-2 text-text-primary">
            <span className="min-w-0 flex-1 truncate text-left font-mono text-xs">{modelLabel}</span>
            <ChevronDown size={12} className="flex-none text-text-muted" />
          </button>
          <button type="button" aria-label={`Effort: ${effortLabel}`} aria-haspopup="dialog" data-testid="effort-button" onClick={() => setSheet("effort")} className="flex h-8 flex-none items-center gap-1 rounded-lg border border-border-light bg-surface-raised px-2 text-xs font-medium text-text-primary">
            Effort: {effortLabel}
            <ChevronDown size={12} className="text-text-muted" />
          </button>
        </div>
      </div>

      {sheet === "history" && (
        <ChatHistorySheet
          threads={history.threads}
          activeId={history.activeId}
          busy={sending}
          onOpen={(id) => {
            setSheet(null);
            openThread(id);
          }}
          onNew={() => {
            setSheet(null);
            newChat();
          }}
          onRename={renameThread}
          onLink={(id, paths) => void linkThread(id, paths)}
          onDelete={deleteThread}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "mode" && <AccessModeSheet value={mode} onPick={setMode} onClose={() => setSheet(null)} />}
      {sheet === "model" && <ModelSheet value={model} onPick={setModel} onClose={() => setSheet(null)} />}
      {sheet === "effort" && <EffortSheet value={effort} onPick={setEffort} onClose={() => setSheet(null)} />}
      {sheet === "context" && <NotePickerSheet title="Note context" onPick={changeContext} onClose={() => setSheet(null)} />}
      {taskId !== null && (
        <TaskDetailSheet
          taskId={taskId}
          onClose={() => setTaskId(null)}
          onOpenNote={(path) => {
            setTaskId(null);
            onOpenNote(path);
          }}
        />
      )}
      {image && <Lightbox src={image.src} alt={image.alt} onClose={() => setImage(null)} />}
    </div>
  );
}

// ---- Pieces -------------------------------------------------------------------------------------------------------------

type MdHandlers = { onOpenTask: (id: number) => void; onOpenNote: (path: string) => void; onOpenImage: (src: string, alt: string | null) => void };

function PendingChip({ item, onRemove, onRetry }: { item: Pending; onRemove: () => void; onRetry: () => void }) {
  const failed = item.status === "failed";
  return (
    <span data-testid="pending-attachment" data-status={item.status} className="relative flex h-9 flex-none items-center gap-1.5 overflow-hidden rounded-full border bg-surface-raised pl-2.5 font-mono text-xs text-text-secondary" style={{ borderColor: failed ? "#EF6461" : "#2F3E48" }}>
      {item.preview ? <img src={item.preview} alt="" className="h-5 w-5 flex-none rounded object-cover" /> : <Pdf size={14} className="flex-none text-text-muted" />}
      <span className="max-w-[120px] truncate">{item.file.name}</span>
      <span className="text-text-muted">{failed ? "failed" : item.status === "uploading" ? `${Math.round(item.progress * 100)}%` : formatSize(item.file.size)}</span>
      {failed && (
        <button type="button" onClick={onRetry} className="-my-1 flex h-11 items-center px-1 text-sm font-semibold text-accent">
          Retry
        </button>
      )}
      <button type="button" aria-label={item.status === "uploading" ? `Cancel ${item.file.name}` : `Remove ${item.file.name}`} onClick={onRemove} className="-my-1 -mr-0.5 flex h-11 w-9 flex-none items-center justify-center text-text-muted">
        <Close size={14} />
      </button>
      {item.status === "uploading" && <span className="absolute inset-x-0 bottom-0 h-[3px] bg-border"><span className="block h-full bg-accent" style={{ width: `${Math.round(item.progress * 100)}%` }} /></span>}
    </span>
  );
}

function AttachmentStrip({ attachments, onImage }: { attachments: ChatAttachment[]; onImage: (src: string, alt: string | null) => void }) {
  return (
    <div className="mb-1.5 flex flex-wrap gap-1.5">
      {attachments.map((a, i) =>
        isImageAttachment(a) ? (
          <button key={i} type="button" aria-label={`Open ${a.name}`} onClick={() => onImage(apiUrl(a.url), a.name)} className="h-16 w-16 overflow-hidden rounded-lg border border-border-strong">
            <img src={apiUrl(a.url)} alt={a.name} className="h-full w-full object-cover" />
          </button>
        ) : (
          <span key={i} className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border border-border-strong px-2.5 font-mono text-xs text-text-secondary">
            <Pdf size={14} className="flex-none" />
            <span className="truncate">{a.name}</span>
            {a.size ? <span className="flex-none text-text-muted">{formatSize(a.size)}</span> : null}
          </span>
        ),
      )}
    </div>
  );
}

const ToolDot = ({ status }: { status: "running" | "ok" | "error" }) =>
  status === "running" ? <Spinner size={12} /> : status === "ok" ? <Check size={14} className="text-teal" aria-label="done" /> : <Close size={14} className="text-danger" aria-label="failed" />;

function ToolPill({ label, status }: { label: string; status: "running" | "ok" | "error" }) {
  return (
    <span data-testid="tool-pill" data-status={status} className="inline-flex min-h-7 max-w-full items-center gap-2 rounded-full border border-border-light bg-surface-raised px-2.5 font-mono text-xs text-text-secondary">
      <span className="flex-none">
        <ToolDot status={status} />
      </span>
      <span className="truncate">{label}</span>
    </span>
  );
}

/** `AGENT ACTIVITY · N STEPS`: collapsed to a line, opens to the tool calls. */
function Activity({ calls }: { calls: { name: string; arguments: Record<string, unknown>; ok: boolean }[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-1" data-testid="agent-activity">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex h-7 items-center gap-1.5 font-mono text-xs text-text-muted">
        <Wrench size={14} />
        AGENT ACTIVITY · {calls.length} STEP{calls.length === 1 ? "" : "S"}
        <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="mt-0.5 flex flex-col items-start gap-1">
          {calls.map((c, i) => (
            <ToolPill key={i} label={describeToolCall(c.name, c.arguments)} status={c.ok ? "ok" : "error"} />
          ))}
        </div>
      )}
    </div>
  );
}

const AssistantBubble = ({ children }: { children: ReactNode }) => (
  <div className="mb-2.5 select-text break-words rounded-[14px] rounded-bl-[4px] border border-border bg-surface-raised px-3 py-2.5 text-[14px] leading-[21px] text-text-secondary [&_.note-body>:first-child]:mt-0 [&_.note-body>:last-child]:mb-0" data-testid="assistant-bubble">
    {children}
  </div>
);

function EntryView({ entry, handlers, onOpenNote, onImage, onApprove, onReject }: { entry: ChatEntry; handlers: MdHandlers; onOpenNote: (path: string) => void; onImage: (src: string, alt: string | null) => void; onApprove: (e: Edit) => void; onReject: (e: Edit) => void }) {
  if (entry.role === "user") {
    return (
      <div className="mb-2 ml-auto w-fit max-w-[88%] select-text rounded-[14px] rounded-br-[4px] border border-border-strong bg-surface-active px-3 py-2 text-[14px] leading-5 text-text-primary" data-testid="user-bubble">
        {entry.attachments && entry.attachments.length > 0 && <AttachmentStrip attachments={entry.attachments} onImage={onImage} />}
        {entry.prompt ? (
          <>
            <span className="mr-1.5 rounded-md bg-accent/15 px-1.5 py-px font-mono text-[13px] text-accent-soft" data-testid="command-badge">
              {entry.prompt.command}
            </span>
            <span className="whitespace-pre-wrap break-words">{entry.prompt.rest}</span>
          </>
        ) : (
          <span className="whitespace-pre-wrap break-words">{entry.content}</span>
        )}
      </div>
    );
  }
  const edits = entry.edits ?? [];
  return (
    <div data-testid="assistant-entry">
      {(entry.toolCalls?.length ?? 0) > 0 && <Activity calls={entry.toolCalls} />}
      {entry.content.trim() && (
        <AssistantBubble>
          <NoteMarkdown content={entry.content} handlers={handlers} compact />
        </AssistantBubble>
      )}
      {entry.written?.length > 0 && (
        <div className="-mt-1 mb-3 flex flex-wrap gap-1.5">
          {entry.written.map((p) => (
            <button key={p} type="button" onClick={() => onOpenNote(p)} className="inline-flex h-11 max-w-full items-center gap-1.5 rounded-full border border-teal/50 bg-teal/10 px-3 font-mono text-xs text-teal">
              <Check size={14} className="flex-none" />
              <span className="truncate">Wrote {noteStem(p)}</span>
            </button>
          ))}
        </div>
      )}
      {edits.map((edit) => (
        <div key={edit.path} className="mb-3">
          <ProposedEditCard edit={edit} onApprove={() => onApprove(edit)} onReject={() => onReject(edit)} onOpenNote={onOpenNote} />
        </div>
      ))}
    </div>
  );
}

/** The turn in flight: what Co-Pilot is thinking and doing, and the answer as it streams in. */
function LiveView({ live, handlers }: { live: LiveProgress; handlers: MdHandlers }) {
  const thought = live.thoughtSubject || live.thoughtText;
  return (
    <div data-testid="live-turn" aria-busy="true">
      <div className="mb-1.5 flex flex-col items-start gap-1">
        {live.tools.map((t, i) => (
          <ToolPill key={`${t.id}-${i}`} label={describeToolCall(t.name, t.arguments)} status={t.status} />
        ))}
        {live.phase === "thinking" && (
          <span data-testid="thought" className="inline-flex min-h-7 max-w-full items-center gap-2 font-mono text-xs text-text-muted">
            <span className="animate-pulse2 text-accent">●</span>
            <span className="min-w-0 break-words">{thought ? thought : "Thinking…"}</span>
          </span>
        )}
      </div>
      {live.streamingText.trim() && (
        <AssistantBubble>
          <NoteMarkdown content={live.streamingText} handlers={handlers} compact />
        </AssistantBubble>
      )}
    </div>
  );
}

