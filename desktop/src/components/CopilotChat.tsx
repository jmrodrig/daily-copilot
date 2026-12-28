import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import { Link, useLocation, type Location } from "react-router-dom";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import "katex/dist/katex.min.css";

import { CHAT_PROMPT, errorDetail, getJson, message, PROMPTS_CHANGED, sendJson, uploadFile, type SavedPrompt } from "../lib/api";
import { isLocalHref, openLocalFile } from "../lib/localFiles";
import {
  CHAT_HISTORY_UPDATED,
  CHAT_NOTE_RELOCATED,
  CHAT_OPEN_THREAD,
  CHAT_SEND_TURN,
  CHAT_SET_THREAD_LINK,
  CHAT_STAGE_ATTACHMENT,
  CHAT_START_LINKED,
  normalizeLinkedPath,
  notifyChatHistoryUpdated,
  relocateLinkedPaths,
  useChatEvent,
  type ChatNoteRelocatedDetail,
  type ChatOpenThreadDetail,
  type ChatSendTurnDetail,
  type ChatSetThreadLinkDetail,
  type ChatStageAttachmentDetail,
  type ChatStartLinkedDetail,
} from "../lib/chat";
import { IllustrationCard } from "../illustrations/overlay/IllustrationCard";
import { parseIllustrationScene } from "../illustrations/schema/scene";
import { notifyNoteUpdated } from "../lib/notes";
import { notePath, useSpace, type InventorVaultMcpSettings } from "../lib/space";
import MediaLightbox, { isPdfUrl } from "./MediaLightbox";
import { cleanMathForClipboard, copyCleanSelection } from "./noteFormatting";
import Popover from "./Popover";
import { AssistantButton } from "./Sidebar";

// Shapes of POST /api/chat(/stream) and POST /api/notes/apply-edit (see ChatResponse etc. in backend/schemas.py).
type AccessMode = "read_only" | "ask_first" | "write_directly";
type Frontmatter = Record<string, unknown>;
type ProposedEdit = {
  path: string;
  content: string;
  frontmatter: Frontmatter;
  previous_content: string | null;
  previous_frontmatter: Frontmatter | null;
  base_hash: string | null;
};
type VaultCheckinFileItem = {
  path: string;
  vault_path: string | null;
  file_hash: string;
  kind: string;
  is_new: boolean;
  current_version: number | null;
  checked_out_to_me: boolean | null;
  child_vault_paths: string[];
};
type ProposedVaultCheckin = {
  files: VaultCheckinFileItem[];
  comment: string;
  keep_checked_out: boolean;
  dirty_documents: string[];
  warnings: string[];
};
type VaultCheckinResultItem = {
  path: string;
  vault_path?: string;
  version?: number;
  ok?: boolean;
};
type ApplyVaultCheckinResponse = {
  ok: boolean;
  results: VaultCheckinResultItem[];
  error?: string | null;
};
type ToolCall = { name: string; arguments: Record<string, unknown>; ok: boolean };
type ChatResponse = {
  reply: string;
  proposed_edits: ProposedEdit[];
  proposed_checkins?: ProposedVaultCheckin[];
  written_paths: string[];
  tool_calls: ToolCall[];
};
// The NDJSON lines of POST /api/chat/stream (see stream_chat in backend/agent.py).
type StreamEvent =
  | { type: "thought"; subject: string | null; text: string }
  | { type: "tool_start"; id: string; name: string; arguments: Record<string, unknown> | null }
  | { type: "tool_end"; id: string; name: string; ok: boolean }
  | { type: "text_delta"; delta: string }
  | { type: "done"; response: ChatResponse }
  | { type: "error"; detail: string; status_code: number };

/** What the agent is doing on the question in flight, as it streams in. */
type LiveToolCall = { id: string; name: string; arguments: Record<string, unknown>; status: "running" | "ok" | "error" };
type LivePhase = "thinking" | "answering" | "finished";
type LiveProgress = {
  thoughtSubject: string | null;
  thoughtText: string | null;
  tools: LiveToolCall[];
  streamingText: string;
  // A thought or tool call came after the last text, so the next text starts a new paragraph.
  textBroken: boolean;
  phase: LivePhase;
};
const NO_PROGRESS: LiveProgress = {
  thoughtSubject: null,
  thoughtText: null,
  tools: [],
  streamingText: "",
  textBroken: false,
  phase: "thinking",
};

type EditStatus =
  | { state: "pending" }
  | { state: "applying" }
  | { state: "applied" }
  | { state: "rejected" }
  | { state: "error"; message: string };
type Edit = ProposedEdit & { status: EditStatus };
type VaultCheckin = ProposedVaultCheckin & { status: EditStatus; results?: VaultCheckinResultItem[] };
/** A saved prompt used at the start of a message, e.g. "/prep Friday design review". */
type UsedPrompt = { command: string; instruction: string; rest: string };
/** A file attached to a question, stored in the space's assets (see ChatAttachment in backend/schemas.py). */
type ChatAttachment = { name: string; url: string; size?: number | null; content_type?: string | null };
type Entry =
  // `attachments` is missing from questions saved before files could be attached.
  | { role: "user"; content: string; prompt: UsedPrompt | null; context: string | null; attachments?: ChatAttachment[] }
  | { role: "assistant"; content: string; edits: Edit[]; checkins?: VaultCheckin[]; written: string[]; toolCalls: ToolCall[] };
/** A conversation, kept in the space's chat history; `linkedNotes` are the notes it's linked to (paths in content/). */
type ChatThread = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  entries: Entry[];
  linkedNotes?: string[];
};
/** A space's conversations (most recent first) and the one open, null for a blank new chat. */
type ChatHistory = { spaceId: number; threads: ChatThread[]; activeId: string | null };

const MODES: { value: AccessMode; label: string }[] = [
  { value: "read_only", label: "Read only" },
  { value: "ask_first", label: "Ask first" },
  { value: "write_directly", label: "Write directly" },
];
const MODE_KEY = "copilot.accessMode";
const CAD_MODE_KEY = "copilot.cadMode";
// The model last picked in the chat (a bare name, e.g. "gemini-2.5-pro" or "claude-opus-4-6").
const MODEL_KEY = "copilot_chat_model";
type Effort = "auto" | "low" | "medium" | "high";
const EFFORTS: { value: Effort; label: string; hint: string }[] = [
  { value: "auto", label: "Auto", hint: "Default (model's native behavior)" },
  { value: "low", label: "Low", hint: "Fast, minimal thinking" },
  { value: "medium", label: "Medium", hint: "Balanced reasoning" },
  { value: "high", label: "High", hint: "Deep reasoning & thinking budget" },
];
// The reasoning effort last picked in the chat; "auto" leaves it to the model.
const EFFORT_KEY = "copilot_reasoning_effort";
const CONTEXT_LINES = 3;
const COMMAND_RE = /^(\/[a-z0-9][a-z0-9_-]*)(?:\s+([\s\S]*))?$/i;
// Per space: its conversations (JSON ChatThread[]), and the id of the open one ("__new__" for a blank new chat).
const historyKey = (spaceId: number) => `copilot.chatHistory.${spaceId}`;
const activeChatKey = (spaceId: number) => `copilot.activeChat.${spaceId}`;
const NEW_CHAT = "__new__";
const MAX_THREADS = 50;
const TITLE_LENGTH = 60;
// How close to the end of the messages (px) counts as being there, and the tallest the question box grows (px).
const NEAR_BOTTOM = 48;
const MAX_INPUT_HEIGHT = 160;
const NO_ENTRIES: Entry[] = [];

// The model picker's sections: Claude models run on the local `claude` CLI (signed in with the user's account, no
// API key); Gemini models run on the Gemini API via LiteLLM (`COPILOT_GEMINI_API_KEY`).
const isClaudeModel = (name: string) => name.startsWith("claude-");
const MODEL_GROUPS: { label: string; badge: string; matches: (name: string) => boolean }[] = [
  { label: "Claude Agent", badge: "Local CLI · No API", matches: isClaudeModel },
  { label: "Gemini Agent", badge: "Gemini API", matches: (name) => !isClaudeModel(name) },
];

/** A litellm model string without its provider (`gemini/gemini-2.5-pro` -> `gemini-2.5-pro`). */
function bareModel(model: string): string {
  return model.split("/").pop() ?? model;
}

function storedEffort(): Effort {
  const value = localStorage.getItem(EFFORT_KEY);
  return EFFORTS.some((e) => e.value === value) ? (value as Effort) : "auto";
}

function storedMode(): AccessMode {
  const value = localStorage.getItem(MODE_KEY);
  return MODES.some((m) => m.value === value) ? (value as AccessMode) : "ask_first";
}

function storedCadMode(): boolean {
  return localStorage.getItem(CAD_MODE_KEY) === "true";
}

const isLinked = (thread: ChatThread) => (thread.linkedNotes?.length ?? 0) > 0;

/** Most recent first, keeping the latest `MAX_THREADS` unlinked ones and every one linked to a note. */
function sortThreads(threads: ChatThread[]): ChatThread[] {
  let unlinked = 0;
  return [...threads]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((thread) => isLinked(thread) || ++unlinked <= MAX_THREADS);
}

/** A thread's linked note paths, cleaned (relative to content/, forward slashes) and without repeats. */
function cleanLinkedNotes(paths: unknown): string[] {
  if (!Array.isArray(paths)) return [];
  const out: string[] = [];
  for (const p of paths) {
    const clean = typeof p === "string" ? normalizeLinkedPath(p) : "";
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

/** A note path's name, as a chip or badge shows it. */
const noteStem = (path: string) => (path.split("/").pop() ?? path).replace(/\.md$/i, "") || path;

type ChatHistoryResponse = {
  space_id: number;
  threads: ChatThread[];
  active_id: string | null;
};

/** Ensure an edit or check-in left applying when the page closed is reset to "Waiting for approval". */
function sanitizeThread(thread: ChatThread): ChatThread {
  const { linkedNotes, ...rest } = thread;
  return {
    ...rest,
    ...(Array.isArray(linkedNotes) && { linkedNotes: cleanLinkedNotes(linkedNotes) }),
    entries: (thread.entries || []).map((entry) =>
      entry.role === "assistant"
        ? {
            ...entry,
            edits: (entry.edits || []).map((e) =>
              e.status.state === "applying" ? { ...e, status: { state: "pending" } } : e,
            ),
            ...(entry.checkins
              ? {
                  checkins: entry.checkins.map((c) =>
                    c.status.state === "applying" ? { ...c, status: { state: "pending" } } : c,
                  ),
                }
              : {}),
          }
        : entry,
    ),
  };
}

/** Merge local and remote threads by id: keep newer updatedAt, keep local-only and remote-only, sort by updatedAt desc. */
function mergeThreads(local: ChatThread[], remote: ChatThread[]): ChatThread[] {
  const map = new Map<string, ChatThread>();
  for (const t of local) {
    map.set(t.id, t);
  }
  for (const r of remote) {
    const existing = map.get(r.id);
    if (!existing) {
      map.set(r.id, r);
    } else {
      if ((r.updatedAt || 0) > (existing.updatedAt || 0)) {
        map.set(r.id, r);
      }
    }
  }
  return sortThreads(Array.from(map.values()));
}

/** The space's saved conversations; an edit left "Saving…" when the page closed is back to waiting for approval. */
function storedHistory(spaceId: number): ChatHistory {
  let threads: ChatThread[] = [];
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(historyKey(spaceId)) ?? "[]");
    if (Array.isArray(saved)) threads = saved as ChatThread[];
  } catch {
    // Unreadable: start a fresh history.
  }
  threads = sortThreads(threads.map(sanitizeThread));
  // The conversation open last, else the most recent one.
  const active = localStorage.getItem(activeChatKey(spaceId));
  const open = active === NEW_CHAT ? undefined : (threads.find((t) => t.id === active) ?? threads[0]);
  return { spaceId, threads, activeId: open?.id ?? null };
}

function saveHistory({ spaceId, threads, activeId }: ChatHistory) {
  try {
    localStorage.setItem(historyKey(spaceId), JSON.stringify(threads));
    localStorage.setItem(activeChatKey(spaceId), activeId ?? NEW_CHAT);
  } catch {
    // Storage full: the conversation goes on, unsaved.
  }
}

/** A conversation's title: its first question on one line, cut at a word near `TITLE_LENGTH` characters. */
function threadTitle(entries: Entry[]): string {
  const first = entries.find((entry) => entry.role === "user");
  if (!first) return "New chat";
  const text =
    (first.prompt ? `${first.prompt.command} ${first.prompt.rest}` : first.content).replace(/\s+/g, " ").trim() ||
    first.attachments?.[0]?.name ||
    "New chat";
  if (text.length <= TITLE_LENGTH) return text;
  const cut = text.slice(0, TITLE_LENGTH);
  const space = cut.lastIndexOf(" ");
  return `${(space > TITLE_LENGTH / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const newThreadId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** When a conversation was last active, e.g. "5m ago", "Yesterday" or "Mar 4". */
function relativeTime(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(Date.now()) - day(time)) / 86_400_000);
  if (days === 0) return `${Math.floor(minutes / 60)}h ago`;
  if (days === 1) return "Yesterday";
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * What the chat shows as its context, the hint sent to the model with each question, and the open note: `isNote` on
 * a note (or template) page, with `noteName` its name (a template's isn't sent as `notePath`).
 */
type PageContext = { label: string; hint: string | null; notePath: string | null; isNote: boolean; noteName: string | null };

function pageContext(location: Location, spaceId: number): PageContext {
  const { pathname } = location;
  const page = (label: string, hint: string | null): PageContext => ({ label, hint, notePath: null, isNote: false, noteName: null });
  if (pathname === "/") return page("Today", "the Today page (the day's schedule)");
  if (pathname === "/note") {
    const params = new URLSearchParams(location.search);
    const path = params.get("path") ?? "";
    const name = path.split("/").pop()?.replace(/\.md$/i, "") || "Note";
    if (params.get("root") === "templates") {
      const label = `${name} template`;
      return { label, hint: path ? `the note template ${path} (not a note)` : null, notePath: null, isNote: !!path, noteName: label };
    }
    const inSpace = Number(params.get("space") ?? spaceId) === spaceId;
    return { label: name, hint: path ? `the note ${path}` : null, notePath: path && inSpace ? path : null, isNote: !!path, noteName: name };
  }
  if (pathname.startsWith("/tasks/")) {
    const view = pathname.slice("/tasks/".length);
    const label = `Tasks · ${view.charAt(0).toUpperCase()}${view.slice(1)}`;
    return page(label, `the ${view} view of the task database`);
  }
  if (pathname.startsWith("/views/")) return page("Tasks · Saved view", "a saved view of the task database");
  if (pathname.startsWith("/plan/")) {
    const code = decodeURIComponent(pathname.slice("/plan/".length));
    return page(`${code} plan`, `the ${code} Gantt plan`);
  }
  const labels: Record<string, string> = {
    "/triage": "Triage",
    "/check-in": "Evening check-in",
    "/emails": "Forwarded emails",
    "/graph": "Notes graph",
    "/people": "People",
  };
  return page(labels[pathname] ?? "Wiki", null);
}

/** The task open in the task panel (`?taskId=`), if any. */
function openTaskId(location: Location): number | null {
  return Number(new URLSearchParams(location.search).get("taskId")) || null;
}

/**
 * The page's context plus the task open in the task panel, if any. With `excludeNote`, an open note is left out (not
 * sent as `note_path`, nor hinted at), keeping the task.
 */
function chatContext(context: PageContext, taskId: number | null, excludeNote: boolean): PageContext {
  const task = taskId === null ? null : `task #${taskId} (open in the task panel)`;
  if (context.isNote && excludeNote) {
    return { ...context, label: taskId !== null ? `Task #${taskId}` : "General", hint: task, notePath: null };
  }
  if (task === null) return context;
  return { ...context, label: `${context.label} · Task #${taskId}`, hint: context.hint ? `${context.hint}, with ${task}` : task };
}

/** What the model sees of a turn: saved prompts expanded, plus what the user did with proposed edits. */
function historyContent(entry: Entry): string {
  if (entry.role === "user") {
    const parts = [];
    if (entry.context) parts.push(`[The user is looking at ${entry.context}]`);
    if (entry.prompt) {
      parts.push(`[Saved prompt ${entry.prompt.command}]\n${entry.prompt.instruction}`);
      if (entry.prompt.rest) parts.push(`User input: ${entry.prompt.rest}`);
    } else {
      parts.push(entry.content);
    }
    return parts.join("\n\n");
  }
  const editOutcomes = entry.edits
    .filter((e) => e.status.state === "applied" || e.status.state === "rejected")
    .map((e) => `[The user ${e.status.state === "applied" ? "approved and saved" : "rejected"} the edit to ${e.path}]`);
  const checkinOutcomes = (entry.checkins ?? [])
    .filter((c) => c.status.state === "applied" || c.status.state === "rejected")
    .map((c) => {
      const paths = c.files.map((f) => f.vault_path ?? f.path).join(", ");
      return c.status.state === "applied"
        ? `[The user approved and checked into Vault: ${paths}]`
        : `[The user rejected the Vault check-in of ${paths}]`;
    });
  return [entry.content, ...editOutcomes, ...checkinOutcomes].join("\n\n");
}

type ProgressEvent = Exclude<StreamEvent, { type: "done" } | { type: "error" }>;

/** The response of a POST /api/chat/stream, passing each progress event on as it arrives. */
async function readResponse(res: Response, onProgress: (event: ProgressEvent) => void): Promise<ChatResponse> {
  if (!res.body) throw new Error("the server sent no answer");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split("\n");
    buffer = done ? "" : (lines.pop() ?? ""); // an incomplete last line waits for the rest
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line) as StreamEvent;
      if (event.type === "error") throw new Error(event.detail || "Chat failed");
      if (event.type === "done") return event.response;
      onProgress(event);
    }
    if (done) throw new Error("the answer stopped before it was complete");
  }
}

function progressWith(progress: LiveProgress, event: ProgressEvent): LiveProgress {
  switch (event.type) {
    case "thought":
      return { ...progress, thoughtSubject: event.subject, thoughtText: event.text || null, textBroken: true, phase: "thinking" };
    case "tool_start": {
      const tool: LiveToolCall = { id: event.id, name: event.name, arguments: event.arguments ?? {}, status: "running" };
      return { ...progress, tools: [...progress.tools, tool], textBroken: true, phase: "thinking" };
    }
    case "tool_end": {
      // The latest running call with this id (ids may repeat across a turn's rounds).
      let index = -1;
      progress.tools.forEach((t, i) => {
        if (t.id === event.id && t.status === "running") index = i;
      });
      const status = event.ok ? "ok" : "error";
      return { ...progress, tools: progress.tools.map((t, i) => (i === index ? { ...t, status } : t)), phase: "thinking" };
    }
    case "text_delta": {
      const text = progress.streamingText;
      // Text after a thought or tool call is a new block of the reply, not more of the same sentence: a blank line
      // between them, so a heading, list or table that starts it parses as one.
      if (progress.textBroken && text && !event.delta.startsWith("\n\n"))
        return { ...progress, streamingText: `${text.trimEnd()}\n\n${event.delta.replace(/^\n/, "")}`, textBroken: false, phase: "answering" };
      return { ...progress, streamingText: text + event.delta, textBroken: false, phase: "answering" };
    }
  }
}

/**
 * Progressively pays out text chunk by chunk to simulate a smooth typewriter/writing delivery
 * when the server returns a bulk reply without live token streaming deltas.
 */
function payoutReply(
  fullText: string,
  onTick: (text: string) => void,
  signal: AbortSignal,
  onRegisterCancel: (fn: () => void) => void,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const tokens = fullText.match(/\S+\s*|\n+/g) || [fullText];
    const totalTokens = tokens.length;
    // Step size ensures responses under 60 words type out word by word, and longer responses
    // finish within ~1.5-2 seconds without feeling sluggish.
    const step = Math.max(1, Math.min(6, Math.ceil(totalTokens / 60)));
    const delayMs = 20;

    let index = 0;
    let current = "";
    let timer: number | null = null;
    let finished = false;

    const finishInstantly = () => {
      if (finished) return;
      finished = true;
      if (timer !== null) window.clearTimeout(timer);
      onTick(fullText);
      resolve();
    };

    onRegisterCancel(finishInstantly);

    if (signal.aborted) {
      finishInstantly();
      return;
    }

    const nextTick = () => {
      if (finished || signal.aborted) {
        finishInstantly();
        return;
      }
      if (index >= tokens.length) {
        finishInstantly();
        return;
      }
      const chunk = tokens.slice(index, index + step).join("");
      current += chunk;
      index += step;
      onTick(current);
      if (index < tokens.length) {
        timer = window.setTimeout(nextTick, delayMs);
      } else {
        finishInstantly();
      }
    };

    nextTick();
  });
}

/**
 * A reply's markdown, with GFM tables, math (KaTeX), interactive technical illustrations (```illustration blocks),
 * and links to local files that open through the backend. Its wrapper copies with `copyCleanSelection`, so math
 * pastes as math rather than its text twice over.
 */
function ChatMarkdown({ content, streaming = false }: { content: string; streaming?: boolean }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex]}
      urlTransform={chatUrlTransform}
      components={streaming ? CHAT_MARKDOWN_STREAMING_COMPONENTS : CHAT_MARKDOWN_COMPONENTS}
    >
      {content}
    </Markdown>
  );
}

/** Keeps links to local files and folders, which react-markdown would strip (as noteUrlTransform in NotePage). */
function chatUrlTransform(url: string): string {
  if (/^file:/i.test(url)) return url;
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // A stray `%`: leave it be.
  }
  return isLocalHref(decoded) ? decoded : defaultUrlTransform(url);
}

function ChatIllustrationBlock({ raw, streaming }: { raw: string; streaming: boolean }) {
  const parsed = useMemo(() => parseIllustrationScene(raw), [raw]);
  const [showRaw, setShowRaw] = useState(false);

  if (parsed.ok) {
    return <IllustrationCard scene={parsed.scene} compact allowMarkup={true} allowInsert={true} />;
  }
  if (streaming) {
    return (
      <div
        data-testid="illustration-streaming-draft"
        className="my-2 flex items-center gap-2.5 rounded-xl border border-accent/40 bg-surface-panel px-3 py-2.5 text-xs text-text-secondary"
      >
        <SpinnerIcon className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-text-primary">Drafting technical illustration…</div>
          <div className="font-mono text-[10px] text-text-muted">{raw.length} chars received</div>
        </div>
      </div>
    );
  }
  return (
    <div
      data-testid="illustration-invalid-fallback"
      className="my-2 rounded-xl border border-border-strong bg-surface-panel p-2.5 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-accent-soft">Could not render illustration</span>
        <button
          type="button"
          onClick={() => setShowRaw((v) => !v)}
          className="rounded border border-border-default px-2 py-0.5 text-[11px] text-text-secondary hover:bg-surface-hover hover:text-text-primary"
        >
          {showRaw ? "Hide raw JSON" : "Show raw JSON"}
        </button>
      </div>
      <p className="mt-1 text-[11px] text-text-muted">{parsed.error}</p>
      {showRaw && (
        <pre className="mt-2 max-h-52 overflow-auto rounded border border-border-default bg-background p-2 font-mono text-[11px] text-text-secondary">
          {raw}
        </pre>
      )}
    </div>
  );
}

function makeChatMarkdownComponents(streaming: boolean): Components {
  return {
    pre: ({ node, ...props }) => {
      const code = node?.children[0];
      const classes = code?.type === "element" && code.tagName === "code" ? code.properties.className : null;
      const isIllustration = code?.type === "element" && Array.isArray(classes) && classes.includes("language-illustration");
      if (isIllustration && code?.type === "element") {
        const raw = code.children.map((child) => (child.type === "text" ? child.value : "")).join("").trim();
        return <ChatIllustrationBlock raw={raw} streaming={streaming} />;
      }
      return <pre {...props} />;
    },
    // A link to a page of the app (a note, a task view) opens in place. The browser won't open a local path from a web
    // page, so a link to one opens through the backend.
    a: ({ node: _node, ref: _ref, ...props }) => {
      const href = props.href;
      if (href && /^\/(?!\/|api\/)/.test(href)) {
        const { href: _href, ...rest } = props;
        return <Link {...rest} to={href} />;
      }
      if (!isLocalHref(href)) return <a {...props} target="_blank" rel="noopener noreferrer" />;
      return (
        <a
          {...props}
          title={href}
          onClick={(e) => {
            e.preventDefault();
            void openLocalFile(href);
          }}
        />
      );
    },
    // Agents cite files as inline code (`\server\share\…`, `Y:\…`): such a span opens the file too.
    code: ({ node: _node, ref: _ref, ...props }) => {
      const text = typeof props.children === "string" ? props.children.trim() : "";
      if (/language-/.test(props.className ?? "") || text.includes("\n") || !isLocalHref(text)) return <code {...props} />;
      return (
        <code
          {...props}
          role="link"
          tabIndex={0}
          title={`Open ${text}`}
          className="cursor-pointer hover:border-accent hover:text-accent"
          onClick={() => void openLocalFile(text)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void openLocalFile(text);
          }}
        />
      );
    },
  };
}

const CHAT_MARKDOWN_COMPONENTS: Components = makeChatMarkdownComponents(false);
const CHAT_MARKDOWN_STREAMING_COMPONENTS: Components = makeChatMarkdownComponents(true);

const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The last two segments of a folder path, e.g. "Projects/C7801". */
function shortPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : parts.join("/") || path;
}

function shortUrl(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    const path = pathname.length > 24 ? `${pathname.slice(0, 24)}…` : pathname;
    return hostname + (path === "/" ? "" : path);
  } catch {
    return url;
  }
}

/** What a tool call does, in words: our own tools, CAD/Vault MCP tools, and the Claude and Gemini CLIs' ones. */
function describeToolCall(name: string, args: Record<string, unknown>): { action: string; target: string } {
  const bareName = name.replace(/^mcp__cad__/, "");
  const text = (...values: unknown[]) => String(values.find((v) => v !== undefined && v !== null && v !== "") ?? "");
  switch (bareName) {
    case "search_local_files":
    case "Glob":
    case "glob":
      return { action: "Searching files", target: text(args.query, args.pattern, args.path) };
    case "Grep":
    case "grep_search":
      return { action: "Searching contents", target: text(args.query, args.pattern) };
    case "list_local_directory":
    case "list_directory":
      return { action: "Listing folder", target: shortPath(text(args.path, args.dir_path)) };
    case "read_local_file":
    case "Read":
    case "read_file":
      return { action: "Reading file", target: basename(text(args.file_path, args.absolute_path, args.path)) };
    case "search_notes":
      return { action: "Searching notes", target: text(args.query) || "recent notes" };
    case "read_note":
      return { action: "Reading note", target: text(args.path) };
    case "write_note":
      return { action: "Writing note", target: text(args.path) };
    case "list_tasks":
      return { action: "Checking tasks", target: text(args.project) || "all projects" };
    case "search_web":
    case "WebSearch":
    case "google_web_search":
      return { action: "Searching the web", target: text(args.query) };
    case "fetch_web_page":
    case "WebFetch":
    case "web_fetch":
      return { action: "Reading web page", target: shortUrl(text(args.url)) };
    case "vault_status":
      return { action: "Checking Vault status", target: "" };
    case "vault_search": {
      const q = text(args.query);
      const folder = text(args.vault_folder);
      return { action: "Searching Vault", target: q && folder ? `${q} · ${folder}` : q || folder || "all files" };
    }
    case "vault_list_folder":
      return { action: "Listing Vault folder", target: text(args.vault_folder) || "$" };
    case "vault_file_details":
      return { action: "Checking Vault file", target: basename(text(args.vault_path)) };
    case "vault_acquire_readonly":
      return { action: "Downloading from Vault", target: basename(text(args.vault_path)) };
    case "vault_checkout":
      return { action: "Checking out from Vault", target: basename(text(args.vault_path)) };
    case "vault_undo_checkout":
      return { action: "Undoing Vault check-out", target: basename(text(args.vault_path)) };
    case "vault_propose_checkin": {
      const paths = Array.isArray(args.paths) ? args.paths.map(String) : [];
      const target = paths.length === 1 ? basename(paths[0]) : paths.length > 1 ? `${paths.length} files` : text(args.comment);
      return { action: "Proposing Vault check-in", target };
    }
    case "cad_inspect_file":
      return { action: "Inspecting CAD file", target: basename(text(args.path)) };
    case "cad_compare_designs": {
      const paths = Array.isArray(args.paths) ? args.paths : [];
      return { action: "Comparing CAD designs", target: paths.length > 0 ? `${paths.length} files` : "" };
    }
    case "inventor_status":
      return { action: "Checking Inventor session", target: "" };
    case "inventor_inspect_live_features":
      return {
        action: "Inspecting live Inventor features",
        target: args.doc_path ? basename(text(args.doc_path)) : "active document",
      };
    case "inventor_capture_view":
      return {
        action: "Capturing Inventor view",
        target: args.width && args.height ? `${args.width}×${args.height}` : "",
      };
    case "inventor_run_com":
      return { action: "Running Inventor script", target: text(args.language) || "python" };
    case "propose_cad_rule":
      return { action: "Proposing CAD rule", target: text(args.rule_title, args.topic) };
    default:
      return { action: bareName, target: Object.values(args).map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(", ") };
  }
}

/** A tool call as the chat lists it, e.g. `search_notes("hull")`. */
function rawToolCall(name: string, args: Record<string, unknown>): string {
  return `${name}(${Object.values(args).map((v) => JSON.stringify(v)).join(", ")})`;
}

/**
 * The chat, in the right-most column (see Layout); `active` is false while it is collapsed. While `pinned`, opening a
 * task leaves the chat expanded.
 */
export default function CopilotChat({
  active,
  onCollapse,
  pinned,
  onPinnedChange,
}: {
  active: boolean;
  onCollapse: () => void;
  pinned: boolean;
  onPinnedChange: (pinned: boolean) => void;
}) {
  const location = useLocation();
  const { spaceId, space } = useSpace();
  // The open conversation lives in the space's history, saved as it changes; it stays put across pages.
  const [history, setHistory] = useState<ChatHistory>(() => storedHistory(spaceId));
  const [historyMenu, setHistoryMenu] = useState(false);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  // The history as last rendered, for handlers that check it before changing it.
  const historyRef = useRef(history);
  historyRef.current = history;
  // A change to conversations linked to notes: pushed straight away (not after the debounce), then told to note pages.
  const pushNowRef = useRef(false);
  // The notes a blank new chat will be linked to once its first question is sent.
  const [pendingLinkedNotes, setPendingLinkedNotes] = useState<string[]>([]);
  // The "All" or "This note" filter of the chat history, and the note-linking popover (with the space's notes).
  const [historyFilter, setHistoryFilter] = useState<"all" | "note">("all");
  const [linkMenu, setLinkMenu] = useState(false);
  const linkButtonRef = useRef<HTMLButtonElement>(null);
  const [spaceNotes, setSpaceNotes] = useState<{ path: string; title: string }[] | null>(null);
  const [noteQuery, setNoteQuery] = useState("");
  const activeThread = history.threads.find((t) => t.id === history.activeId) ?? null;
  const entries = activeThread?.entries ?? NO_ENTRIES;
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<AccessMode>(storedMode);
  const [cadMode, setCadMode] = useState<boolean>(storedCadMode);
  const [sending, setSending] = useState(false);
  const [liveProgress, setLiveProgress] = useState<LiveProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The model picked (else the server's default, once known), and the ones on offer (GET /api/models).
  const [model, setModel] = useState<string | null>(() => localStorage.getItem(MODEL_KEY));
  const [models, setModels] = useState<string[]>([]);
  const [modelMenu, setModelMenu] = useState(false);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  // POST /api/models/refresh in flight, and how the last one went (shown in the model picker).
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  const [effort, setEffort] = useState<Effort>(storedEffort);
  const [effortMenu, setEffortMenu] = useState(false);
  const effortButtonRef = useRef<HTMLButtonElement>(null);
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState(false);
  // The entry whose reply was just copied, shown as "Copied" for a moment.
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  // Aborts the question in flight (Stop, a space change, or unmounting).
  const abortControllerRef = useRef<AbortController | null>(null);
  const stopPayoutRef = useRef<(() => void) | null>(null);
  // The messages' scroll container and its content; while pinned, it follows the conversation's end as it grows.
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pinnedToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Files attached to the question being written, the ones still uploading, and why one couldn't be.
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState<{ id: string; name: string }[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The attachment opened in the lightbox.
  const [openedAttachment, setOpenedAttachment] = useState<ChatAttachment | null>(null);
  // The open note can be left out of the chat's context (kept so across pages while the chat stays mounted).
  const [excludeOpenNote, setExcludeOpenNote] = useState(false);
  const taskId = openTaskId(location);
  const rawContext = pageContext(location, spaceId);
  const context = chatContext(rawContext, taskId, excludeOpenNote);

  // Remote sync: merge local history with backend, debounce PUT on local changes, refetch on focus.
  const lastRemoteSnapshotRef = useRef<string>("");
  const syncTimeoutRef = useRef<number | null>(null);
  const sendingRef = useRef(sending);
  sendingRef.current = sending;

  const pushRemoteHistory = useCallback(async (currentHistory: ChatHistory) => {
    try {
      const payload = {
        space_id: currentHistory.spaceId,
        threads: currentHistory.threads,
        active_id: currentHistory.activeId,
      };
      const snapshot = JSON.stringify(payload);
      if (snapshot === lastRemoteSnapshotRef.current) return;

      const res = await sendJson<ChatHistoryResponse>("PUT", "/api/chat/history", payload);
      lastRemoteSnapshotRef.current = JSON.stringify({
        space_id: res.space_id,
        threads: sortThreads((res.threads || []).map(sanitizeThread)),
        active_id: res.active_id ?? null,
      });
    } catch {
      // Sync failed: will retry on next edit or window focus
    }
  }, []);

  const pullRemoteHistory = useCallback(
    async (targetSpaceId: number) => {
      try {
        const data = await getJson<ChatHistoryResponse>(`/api/chat/history?space_id=${targetSpaceId}`);
        if (data.space_id !== targetSpaceId) return;

        const remoteThreads = sortThreads((data.threads || []).map(sanitizeThread));
        const remoteActiveId = data.active_id ?? null;

        setHistory((prev) => {
          if (prev.spaceId !== targetSpaceId) return prev;

          const merged = mergeThreads(prev.threads, remoteThreads);
          const activeId =
            prev.activeId && merged.some((t) => t.id === prev.activeId)
              ? prev.activeId
              : remoteActiveId && merged.some((t) => t.id === remoteActiveId)
                ? remoteActiveId
                : null;

          const nextHistory: ChatHistory = {
            spaceId: targetSpaceId,
            threads: merged,
            activeId,
          };

          const remoteSnapshot = JSON.stringify({
            space_id: targetSpaceId,
            threads: remoteThreads,
            active_id: remoteActiveId,
          });

          const mergedSnapshot = JSON.stringify({
            space_id: targetSpaceId,
            threads: merged,
            active_id: activeId,
          });

          lastRemoteSnapshotRef.current = remoteSnapshot;

          if (mergedSnapshot !== remoteSnapshot) {
            if (syncTimeoutRef.current !== null) window.clearTimeout(syncTimeoutRef.current);
            syncTimeoutRef.current = window.setTimeout(() => {
              void pushRemoteHistory(nextHistory);
            }, 1000);
          }

          saveHistory(nextHistory);
          return nextHistory;
        });
      } catch {
        // Offline or network error: carry on with local history
      }
    },
    [pushRemoteHistory],
  );

  // A conversation (and its proposed edits) belongs to one space: pick up that space's history when it changes.
  useEffect(() => {
    stopPayoutRef.current?.();
    abortControllerRef.current?.abort();
    if (syncTimeoutRef.current !== null) window.clearTimeout(syncTimeoutRef.current);
    lastRemoteSnapshotRef.current = "";
    setHistory((prev) => (prev.spaceId === spaceId ? prev : storedHistory(spaceId)));
    setPendingLinkedNotes([]);
    setSpaceNotes(null);
    setError(null);
    void pullRemoteHistory(spaceId);
  }, [spaceId, pullRemoteHistory]);

  useEffect(() => {
    saveHistory(history);
    const snapshot = JSON.stringify({
      space_id: history.spaceId,
      threads: history.threads,
      active_id: history.activeId,
    });
    const now = pushNowRef.current;
    pushNowRef.current = false;
    if (snapshot !== lastRemoteSnapshotRef.current) {
      if (syncTimeoutRef.current !== null) window.clearTimeout(syncTimeoutRef.current);
      syncTimeoutRef.current = null;
      if (now) {
        // A link changed: saved now, so a note page listing its conversations doesn't load them before it is.
        void pushRemoteHistory(history).then(() => notifyChatHistoryUpdated(history.spaceId));
      } else {
        syncTimeoutRef.current = window.setTimeout(() => {
          void pushRemoteHistory(history);
        }, 1000);
      }
    } else if (now) {
      notifyChatHistoryUpdated(history.spaceId);
    }
  }, [history, pushRemoteHistory]);

  useEffect(() => {
    const handleFocus = () => {
      if (!sendingRef.current) {
        void pullRemoteHistory(spaceId);
      }
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [spaceId, pullRemoteHistory]);

  useEffect(() => {
    return () => {
      stopPayoutRef.current?.();
      abortControllerRef.current?.abort();
      if (syncTimeoutRef.current !== null) window.clearTimeout(syncTimeoutRef.current);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    getJson<{ chat_model?: string }>("/health")
      .then((data) => setModel((picked) => picked ?? (data.chat_model ? bareModel(data.chat_model) : null)))
      .catch(() => {});
    getJson<string[]>("/api/models")
      .then((list) => {
        setModels(list);
        setModel((picked) => {
          if (!picked || list.includes(picked)) return picked;
          localStorage.removeItem(MODEL_KEY);
          return list[0] ?? null;
        });
      })
      .catch(() => {});
  }, []);

  function pickModel(next: string) {
    setModel(next);
    localStorage.setItem(MODEL_KEY, next);
  }

  /** Rediscover the available models (POST /api/models/refresh); a picked model no longer offered falls back. */
  async function refreshModels() {
    setRefreshingModels(true);
    setRefreshNote(null);
    try {
      const res = await sendJson<{ models: string[]; claude?: { warnings?: string[] }; gemini?: { warnings?: string[] } }>(
        "POST",
        "/api/models/refresh",
      );
      const list = res.models ?? [];
      setModels(list);
      setModel((picked) => {
        if (picked && list.includes(picked)) return picked;
        localStorage.removeItem(MODEL_KEY);
        return list[0] ?? null;
      });
      const warnings = (res.claude?.warnings?.length ?? 0) + (res.gemini?.warnings?.length ?? 0);
      setRefreshNote(warnings ? `Updated (${warnings} warning${warnings === 1 ? "" : "s"})` : "Updated");
    } catch (err) {
      setRefreshNote(`Refresh failed: ${message(err)}`);
    } finally {
      setRefreshingModels(false);
    }
  }

  function pickEffort(next: Effort) {
    setEffort(next);
    localStorage.setItem(EFFORT_KEY, next);
  }

  // Each space has its own slash commands.
  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      getJson<SavedPrompt[]>(`/api/prompts?space_id=${spaceId}`, controller.signal)
        .then(setPrompts)
        .catch(() => {});
    setPrompts([]);
    load();
    window.addEventListener(PROMPTS_CHANGED, load);
    return () => {
      controller.abort();
      window.removeEventListener(PROMPTS_CHANGED, load);
    };
  }, [spaceId]);

  useEffect(() => {
    localStorage.setItem(MODE_KEY, mode);
  }, [mode]);
  useEffect(() => {
    localStorage.setItem(CAD_MODE_KEY, String(cadMode));
  }, [cadMode]);

  /** Puts the messages at their very end, at once. Only their own container scrolls, never its ancestors. */
  const snapToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  /** Goes to the end of the messages, and follows it from there on. */
  function scrollToBottom(behavior: ScrollBehavior = "auto") {
    pinnedToBottomRef.current = true;
    setShowScrollToBottom(false);
    if (behavior === "auto") snapToBottom();
    else scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior });
  }

  /**
   * Scrolling up, however little, stops following the end; coming back near it resumes. The direction matters: a
   * smooth jump down passes through positions far from the end, and the first frames of a wheel up are still near it.
   */
  function handleMessagesScroll() {
    const el = scrollRef.current;
    if (!el || el.clientHeight === 0) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const movedUp = el.scrollTop < lastScrollTopRef.current;
    const movedDown = el.scrollTop > lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    if (dist <= 1 || (movedDown && dist <= NEAR_BOTTOM)) pinnedToBottomRef.current = true;
    else if (movedUp) pinnedToBottomRef.current = false;
    setShowScrollToBottom(!pinnedToBottomRef.current && dist > NEAR_BOTTOM);
  }

  // Another conversation (or space) opens at its end.
  useLayoutEffect(() => {
    pinnedToBottomRef.current = true;
    setShowScrollToBottom(false);
  }, [activeThread?.id, spaceId]);
  useLayoutEffect(() => {
    if (pinnedToBottomRef.current) snapToBottom();
  }, [entries, sending, liveProgress, activeThread?.id, spaceId, snapToBottom]);
  // Sizes also change between renders: tables, math and images laid out late, a diff opened, the pane resized.
  useEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const settle = () => {
      if (el.clientHeight === 0) return; // the chat is collapsed
      if (pinnedToBottomRef.current) snapToBottom();
      else setShowScrollToBottom(el.scrollHeight - el.scrollTop - el.clientHeight > NEAR_BOTTOM);
    };
    // A smooth jump interrupted on its way (e.g. the scrollbar was grabbed) no longer follows the end.
    const scrollEnded = () => {
      if (el.clientHeight === 0 || el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM) return;
      pinnedToBottomRef.current = false;
      setShowScrollToBottom(true);
    };
    const observer = new ResizeObserver(settle);
    observer.observe(el);
    observer.observe(content);
    el.addEventListener("scrollend", scrollEnded);
    return () => {
      observer.disconnect();
      el.removeEventListener("scrollend", scrollEnded);
    };
  }, [snapToBottom]);
  useEffect(() => {
    if (active) inputRef.current?.focus();
  }, [active]);

  const multiline = input.includes("\n");
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const adjust = () => {
      const messages = scrollRef.current;
      const messagesTop = messages?.scrollTop ?? 0;
      el.style.height = "auto";
      const height = el.scrollHeight + el.offsetHeight - el.clientHeight; // with its borders
      el.style.height = `${Math.min(height, MAX_INPUT_HEIGHT)}px`;
      el.style.overflowY = height > MAX_INPUT_HEIGHT ? "auto" : "hidden";
      // Measuring at `auto` height resized the messages for a moment, which may have moved them: put them back.
      if (pinnedToBottomRef.current) snapToBottom();
      else if (messages) messages.scrollTop = messagesTop;
    };
    adjust();
    let lastWidth = el.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (el.offsetWidth !== lastWidth) {
        lastWidth = el.offsetWidth;
        adjust();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [input, multiline, snapToBottom]);

  // The command menu is open while the input is a lone "/word" (no space yet).
  const menuItems = useMemo(() => {
    if (menuDismissed || !/^\/\S*$/.test(input)) return [];
    const typed = input.toLowerCase();
    return prompts.filter((p) => p.command.startsWith(typed));
  }, [input, prompts, menuDismissed]);
  const highlighted = Math.min(menuIndex, Math.max(menuItems.length - 1, 0));

  // A question written in from elsewhere (a listen widget's "Summarize Meeting"), ready to be checked and sent.
  useEffect(() => {
    const prompted = (event: Event) => {
      const text = (event as CustomEvent<string>).detail;
      if (typeof text !== "string" || !text) return;
      setInput(text);
      setMenuDismissed(true);
      setTimeout(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(text.length, text.length);
        }
      });
    };
    window.addEventListener(CHAT_PROMPT, prompted);
    return () => window.removeEventListener(CHAT_PROMPT, prompted);
  }, []);

  function changeInput(value: string) {
    setInput(value);
    setMenuIndex(0);
    if (!value.startsWith("/")) setMenuDismissed(false);
  }

  function pickCommand(prompt: SavedPrompt) {
    setInput(`${prompt.command} `);
    setMenuDismissed(true);
    inputRef.current?.focus();
  }

  /** The saved prompt a message starts with, if any. */
  function usedPrompt(text: string): UsedPrompt | null {
    const match = COMMAND_RE.exec(text);
    const prompt = match && prompts.find((p) => p.command === match[1].toLowerCase());
    return prompt ? { command: prompt.command, instruction: prompt.instruction, rest: (match[2] ?? "").trim() } : null;
  }

  /** Whether the conversation `id` is linked to a note: its changes are then pushed (and told) straight away. */
  const linkedThread = (id: string) => !!historyRef.current.threads.find((t) => t.id === id && isLinked(t));

  /** Opens a new conversation with its first turns (linked to `linkedNotes`, if any); returns its id. */
  function startThread(first: Entry[], linkedNotes: string[] = []): string {
    const now = Date.now();
    const thread: ChatThread = {
      id: newThreadId(),
      title: threadTitle(first),
      createdAt: now,
      updatedAt: now,
      entries: first,
      ...(linkedNotes.length > 0 && { linkedNotes }),
    };
    if (linkedNotes.length > 0) pushNowRef.current = true;
    // Seen by the next handler before the render (send's own updateThread calls).
    historyRef.current = { ...historyRef.current, threads: [thread, ...historyRef.current.threads] };
    setHistory((prev) => ({ ...prev, threads: sortThreads([thread, ...prev.threads]), activeId: thread.id }));
    setPendingLinkedNotes([]);
    return thread.id;
  }

  /** Changes a conversation's turns (if it is still in the history); one left with none is dropped. */
  function updateThread(id: string, update: (entries: Entry[]) => Entry[]) {
    if (linkedThread(id)) pushNowRef.current = true;
    setHistory((prev) => {
      const thread = prev.threads.find((t) => t.id === id);
      if (!thread) return prev;
      const next = update(thread.entries);
      if (next.length === 0) {
        const threads = prev.threads.filter((t) => t.id !== id);
        return { ...prev, threads, activeId: prev.activeId === id ? null : prev.activeId };
      }
      const changed = { ...thread, title: threadTitle(next), updatedAt: Date.now(), entries: next };
      return { ...prev, threads: sortThreads(prev.threads.map((t) => (t.id === id ? changed : t))) };
    });
  }

  /** A blank conversation; the one open stays in the history. */
  function startNewChat() {
    setHistory((prev) => ({ ...prev, activeId: null }));
    setPendingLinkedNotes([]);
    setError(null);
  }

  function openThread(id: string) {
    setHistory((prev) => ({ ...prev, activeId: id }));
    setPendingLinkedNotes([]);
    setError(null);
    setHistoryMenu(false);
  }

  function deleteThread(id: string) {
    if (linkedThread(id)) pushNowRef.current = true;
    setHistory((prev) => ({
      ...prev,
      threads: prev.threads.filter((t) => t.id !== id),
      activeId: prev.activeId === id ? null : prev.activeId,
    }));
    if (id === history.activeId) setError(null);
  }

  /**
   * Links the conversation `threadId` to the note `path`, or unlinks it: saved straight away, and told to note pages.
   * A conversation not in this window's history yet (started on another device) is changed on the server.
   */
  function setThreadNoteLink(threadId: string, path: string, action: "link" | "unlink") {
    const clean = normalizeLinkedPath(path);
    if (!clean) return;
    const relink = (links: string[] | undefined) => {
      const current = links ?? [];
      return action === "link" ? (current.includes(clean) ? current : [...current, clean]) : current.filter((p) => p !== clean);
    };
    const thread = historyRef.current.threads.find((t) => t.id === threadId);
    if (!thread) {
      void relinkOnServer(threadId, relink);
      return;
    }
    if (relink(thread.linkedNotes).length === (thread.linkedNotes?.length ?? 0)) return;
    pushNowRef.current = true;
    setHistory((prev) => {
      const found = prev.threads.find((t) => t.id === threadId);
      if (!found) return prev;
      const changed = { ...found, linkedNotes: relink(found.linkedNotes), updatedAt: Math.max(Date.now(), found.updatedAt + 1) };
      return { ...prev, threads: sortThreads(prev.threads.map((t) => (t.id === threadId ? changed : t))) };
    });
  }

  /** Changes the links of a conversation only the server has (PATCH /api/chat/history/{id}/links), then catches up. */
  async function relinkOnServer(threadId: string, relink: (links: string[] | undefined) => string[]) {
    const targetSpaceId = spaceId;
    try {
      const data = await getJson<ChatHistoryResponse>(`/api/chat/history?space_id=${targetSpaceId}`);
      const thread = (data.threads || []).find((t) => t.id === threadId);
      if (!thread) return;
      await sendJson("PATCH", `/api/chat/history/${encodeURIComponent(threadId)}/links`, {
        space_id: targetSpaceId,
        linked_notes: relink(cleanLinkedNotes(thread.linkedNotes)),
      });
      await pullRemoteHistory(targetSpaceId);
    } catch {
      // Not changed: the note page shows it as it was once it reloads.
    } finally {
      notifyChatHistoryUpdated(targetSpaceId);
    }
  }

  /** Links the open conversation (or, before its first question, the blank new chat) to a note, or unlinks it. */
  function toggleActiveNoteLink(path: string) {
    const clean = normalizeLinkedPath(path);
    if (activeThread) {
      setThreadNoteLink(activeThread.id, clean, activeThread.linkedNotes?.includes(clean) ? "unlink" : "link");
    } else {
      setPendingLinkedNotes((current) => (current.includes(clean) ? current.filter((p) => p !== clean) : [...current, clean]));
    }
  }

  // Asked from a note page (see lib/chat): open one of its conversations, start one linked to it, link or unlink one.
  useChatEvent<ChatOpenThreadDetail>(CHAT_OPEN_THREAD, ({ spaceId: target, threadId }) => {
    if (target !== spaceId || sendingRef.current) return;
    if (historyRef.current.threads.some((t) => t.id === threadId)) {
      openThread(threadId);
      return;
    }
    // Started in another window or on another device: catch up first.
    void pullRemoteHistory(spaceId).then(() => {
      setHistory((prev) => (prev.threads.some((t) => t.id === threadId) ? { ...prev, activeId: threadId } : prev));
      setPendingLinkedNotes([]);
      setError(null);
    });
  });
  useChatEvent<ChatStartLinkedDetail>(CHAT_START_LINKED, ({ spaceId: target, notePath: path }) => {
    if (target !== spaceId || sendingRef.current) return;
    startNewChat();
    setPendingLinkedNotes([normalizeLinkedPath(path)]);
    setTimeout(() => inputRef.current?.focus());
  });
  useChatEvent<ChatSetThreadLinkDetail>(CHAT_SET_THREAD_LINK, ({ spaceId: target, threadId, notePath: path, action }) => {
    if (target === spaceId) setThreadNoteLink(threadId, path, action);
  });
  // A note was renamed, moved or deleted (the backend already moved its links along): so is it here, lest the next
  // save put the old path back.
  useChatEvent<ChatNoteRelocatedDetail>(CHAT_NOTE_RELOCATED, ({ spaceId: target, oldPath, newPath }) => {
    if (target !== spaceId) return;
    setPendingLinkedNotes((current) => relocateLinkedPaths(current, oldPath, newPath));
    setHistory((prev) => {
      let changed = false;
      const threads = prev.threads.map((t) => {
        if (!t.linkedNotes?.length) return t;
        const next = relocateLinkedPaths(t.linkedNotes, oldPath, newPath);
        if (next.length === t.linkedNotes.length && next.every((p, i) => p === t.linkedNotes?.[i])) return t;
        changed = true;
        return { ...t, linkedNotes: next, updatedAt: Math.max(Date.now(), t.updatedAt + 1) };
      });
      return changed ? { ...prev, threads: sortThreads(threads) } : prev;
    });
  });
  // Another window changed the space's conversations: catch up.
  useChatEvent<{ spaceId: number }>(CHAT_HISTORY_UPDATED, ({ spaceId: target, remote }) => {
    if (remote && target === spaceId && !sendingRef.current) void pullRemoteHistory(spaceId);
  });

  // Whiteboard "Send to assistant": stage rasterized sketch + optional slash command in the composer.
  useChatEvent<ChatStageAttachmentDetail>(CHAT_STAGE_ATTACHMENT, ({ files, prompt, newChat }) => {
    if (newChat && !sendingRef.current) {
      startNewChat();
      setPendingAttachments([]);
      setAttachError(null);
    }
    if (files?.length) void attachFiles(files);
    if (typeof prompt === "string") {
      setInput(prompt);
      setMenuDismissed(prompt.startsWith("/"));
      setTimeout(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(prompt.length, prompt.length);
        }
      });
    }
  });

  // Illustration "Markup & Revise": auto-send composited PNG + world coordinates directly to the active thread.
  useChatEvent<ChatSendTurnDetail>(CHAT_SEND_TURN, ({ text, attachments: preUploaded = [], files = [] }) => {
    if (sendingRef.current) return;
    void (async () => {
      const uploaded: ChatAttachment[] = [...preUploaded];
      for (const file of files) {
        try {
          const { url } = await uploadFile(spaceId, file);
          uploaded.push({ name: file.name, url, size: file.size, content_type: file.type || null });
        } catch (err) {
          setAttachError(`Could not attach ${file.name} (${message(err)}).`);
          return;
        }
      }
      await sendTurn(text, uploaded, { clearComposer: false });
    })();
  });

  // The space's notes, for linking the conversation to one: loaded as the popover opens.
  useEffect(() => {
    if (!linkMenu) return;
    setNoteQuery("");
    const controller = new AbortController();
    getJson<{ path: string; title: string }[]>(`/api/notes?space_id=${spaceId}`, controller.signal)
      .then(setSpaceNotes)
      .catch(() => {});
    return () => controller.abort();
  }, [linkMenu, spaceId]);

  /** Upload files to the space's assets, to go with the question being written. */
  async function attachFiles(files: File[]) {
    if (!files.length) return;
    setAttachError(null);
    await Promise.all(
      files.map(async (file) => {
        const id = newThreadId();
        setUploading((all) => [...all, { id, name: file.name }]);
        try {
          const { url } = await uploadFile(spaceId, file);
          const attachment = { name: file.name, url, size: file.size, content_type: file.type || null };
          setPendingAttachments((all) => [...all, attachment]);
        } catch (err) {
          setAttachError(`Could not attach ${file.name} (${message(err)}).`);
        } finally {
          setUploading((all) => all.filter((u) => u.id !== id));
        }
      }),
    );
  }

  /** Files pasted in the input are attached; pasted text is typed as usual. */
  function handlePaste(e: ReactClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData.files);
    if (!files.length) return;
    e.preventDefault();
    void attachFiles(files);
  }

  function handleDrop(e: ReactDragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setDragOver(false);
    void attachFiles(Array.from(e.dataTransfer.files));
  }

  /** A PDF or image attachment opens in the lightbox; any other file is downloaded. */
  function openAttachment(attachment: ChatAttachment) {
    if (isPdfUrl(attachment.url) || isImageAttachment(attachment)) {
      setOpenedAttachment(attachment);
      return;
    }
    const link = document.createElement("a");
    link.href = attachment.url;
    link.download = attachment.name;
    link.click();
  }

  async function sendTurn(rawText: string, rawAttachments: ChatAttachment[], { clearComposer = true }: { clearComposer?: boolean } = {}) {
    const text = rawText.trim();
    const attachments = rawAttachments;
    if ((!text && !attachments.length) || sendingRef.current) return;
    const question: Entry = { role: "user", content: text, prompt: usedPrompt(text), context: context.hint, attachments };
    const currentEntries = historyRef.current.threads.find((t) => t.id === historyRef.current.activeId)?.entries ?? NO_ENTRIES;
    const currentActiveId = historyRef.current.activeId;
    const next: Entry[] = [...currentEntries, question];
    const threadId = currentActiveId ?? startThread(next, pendingLinkedNotes);
    if (currentActiveId) updateThread(threadId, () => next);
    if (clearComposer) {
      setInput("");
      setPendingAttachments([]);
      setAttachError(null);
      setMenuDismissed(false);
    }
    setError(null);
    setSending(true);
    setLiveProgress(NO_PROGRESS);
    scrollToBottom();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    stopPayoutRef.current = null;
    const turnMode = mode;
    const turnCadMode = cadMode;
    try {
      const res = await fetch("/api/chat/stream", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: next.map((entry) => ({
            role: entry.role,
            content: historyContent(entry),
            attachments: entry.role === "user" ? (entry.attachments ?? []) : [],
          })),
          access_mode: turnMode,
          cad_mode: turnCadMode,
          space_id: spaceId,
          note_path: context.notePath,
          model: model ?? undefined,
          reasoning_effort: effort === "auto" ? null : effort,
        }),
      });
      if (!res.ok) throw new Error(await errorDetail(res));

      const toolArgs = new Map<string, Record<string, unknown>>();
      let latestProgress: LiveProgress = { ...NO_PROGRESS, phase: "thinking" };

      const body = await readResponse(res, (event) => {
        if (event.type === "tool_start" && event.arguments) {
          toolArgs.set(event.id, event.arguments);
        } else if (event.type === "tool_end" && event.name === "write_note" && event.ok && turnMode === "write_directly") {
          const args = toolArgs.get(event.id);
          const p = args?.path;
          if (typeof p === "string") notifyNoteUpdated(spaceId, p);
        }
        setLiveProgress((progress) => {
          const nextProg = progressWith(progress ?? NO_PROGRESS, event);
          latestProgress = nextProg;
          return nextProg;
        });
      });

      if (body.written_paths && body.written_paths.length > 0) {
        for (const p of body.written_paths) {
          notifyNoteUpdated(spaceId, p);
        }
      }

      // If the response arrived in bulk without live token streaming, pay out progressively
      if (body.reply && latestProgress.streamingText.trim() !== body.reply.trim()) {
        setLiveProgress((prev) => ({
          ...(prev ?? NO_PROGRESS),
          phase: "answering",
        }));
        await payoutReply(
          body.reply,
          (currentText) => {
            setLiveProgress((prev) => ({
              ...(prev ?? NO_PROGRESS),
              phase: "answering",
              streamingText: currentText,
            }));
          },
          controller.signal,
          (cancelFn) => {
            stopPayoutRef.current = cancelFn;
          },
        );
        stopPayoutRef.current = null;
      }

      // Finished phase: show finished indicator for 400ms before adding to transcript
      setLiveProgress((prev) => ({
        ...(prev ?? NO_PROGRESS),
        phase: "finished",
        streamingText: body.reply,
      }));
      await new Promise((resolve) => setTimeout(resolve, 400));

      const proposedCheckins: VaultCheckin[] = (body.proposed_checkins ?? []).map((checkin) => ({
        ...checkin,
        status: { state: "pending" },
      }));

      updateThread(threadId, (prev) => [
        ...prev,
        {
          role: "assistant",
          content: body.reply,
          edits: body.proposed_edits.map((edit) => ({ ...edit, status: { state: "pending" } })),
          ...(proposedCheckins.length > 0 ? { checkins: proposedCheckins } : {}),
          written: body.written_paths,
          toolCalls: body.tool_calls,
        },
      ]);
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === "AbortError") {
        // Stopped on purpose: keep the question in the chat, from where it can be edited and sent again.
        setError(null);
        return;
      }
      // Put the question back so it can be retried without two user turns in a row (a new chat's thread goes away).
      updateThread(threadId, () => currentEntries);
      if (clearComposer) {
        setInput(text);
        setPendingAttachments(attachments);
      }
      setError(message(err));
    } finally {
      stopPayoutRef.current = null;
      setSending(false);
      setLiveProgress(null);
      if (abortControllerRef.current === controller) abortControllerRef.current = null;
    }
  }

  function send() {
    if (uploading.length) return;
    void sendTurn(input, pendingAttachments, { clearComposer: true });
  }

  function stop() {
    if (stopPayoutRef.current) {
      stopPayoutRef.current();
      stopPayoutRef.current = null;
      return;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }

  /**
   * Copies a reply as formatted HTML (rendered in `container`, its math cleaned as `cleanMathForClipboard` does), for
   * pasting into a note, and as its markdown.
   */
  async function copyReply(index: number, text: string, container?: HTMLElement | null) {
    try {
      if (!container || typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) throw new Error("no rich copy");
      const clone = container.cloneNode(true) as HTMLElement;
      cleanMathForClipboard(clone);
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([clone.innerHTML], { type: "text/html" }),
          "text/plain": new Blob([text], { type: "text/plain" }),
        }),
      ]);
    } catch {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        return;
      }
    }
    setCopiedIndex(index);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => {
      setCopiedIndex(null);
      copiedTimerRef.current = null;
    }, 2000);
  }

  /** Puts a past question back in the input, cursor at the end, to be changed and sent again. */
  function editPrompt(entry: Extract<Entry, { role: "user" }>) {
    const text = entry.prompt ? `${entry.prompt.command}${entry.prompt.rest ? ` ${entry.prompt.rest}` : ""}` : entry.content;
    setInput(text);
    setPendingAttachments(entry.attachments ?? []);
    setMenuDismissed(true);
    setTimeout(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.setSelectionRange(text.length, text.length);
      }
    }, 0);
  }

  function setEditStatus(threadId: string, entryIndex: number, path: string, status: EditStatus) {
    updateThread(threadId, (prev) =>
      prev.map((entry, i) =>
        i === entryIndex && entry.role === "assistant"
          ? { ...entry, edits: entry.edits.map((e) => (e.path === path ? { ...e, status } : e)) }
          : entry,
      ),
    );
  }

  async function approve(threadId: string, entryIndex: number, edit: Edit) {
    setEditStatus(threadId, entryIndex, edit.path, { state: "applying" });
    try {
      const res = await fetch("/api/notes/apply-edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          space_id: spaceId,
          path: edit.path,
          content: edit.content,
          frontmatter: edit.frontmatter,
          base_hash: edit.base_hash,
        }),
      });
      if (!res.ok) throw new Error(await errorDetail(res));
      setEditStatus(threadId, entryIndex, edit.path, { state: "applied" });
      notifyNoteUpdated(spaceId, edit.path);
    } catch (err: unknown) {
      setEditStatus(threadId, entryIndex, edit.path, { state: "error", message: message(err) });
    }
  }

  function updateCheckin(threadId: string, entryIndex: number, checkinIndex: number, patch: Partial<VaultCheckin>) {
    updateThread(threadId, (prev) =>
      prev.map((entry, i) =>
        i === entryIndex && entry.role === "assistant" && entry.checkins
          ? {
              ...entry,
              checkins: entry.checkins.map((c, ci) => (ci === checkinIndex ? { ...c, ...patch } : c)),
            }
          : entry,
      ),
    );
  }

  async function approveCheckin(
    threadId: string,
    entryIndex: number,
    checkinIndex: number,
    checkin: VaultCheckin,
    comment: string,
    keepCheckedOut: boolean,
  ) {
    updateCheckin(threadId, entryIndex, checkinIndex, {
      comment,
      keep_checked_out: keepCheckedOut,
      status: { state: "applying" },
    });
    try {
      const res = await fetch("/api/cad/apply-checkin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          space_id: spaceId,
          files: checkin.files,
          comment,
          keep_checked_out: keepCheckedOut,
        }),
      });
      if (!res.ok) throw new Error(await errorDetail(res));
      const body = (await res.json()) as ApplyVaultCheckinResponse;
      if (!body.ok) {
        throw new Error(body.error || "Vault check-in failed");
      }
      updateCheckin(threadId, entryIndex, checkinIndex, {
        status: { state: "applied" },
        results: body.results,
      });
    } catch (err: unknown) {
      updateCheckin(threadId, entryIndex, checkinIndex, {
        status: { state: "error", message: message(err) },
      });
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (menuItems.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setMenuIndex((highlighted + step + menuItems.length) % menuItems.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pickCommand(menuItems[highlighted]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuDismissed(true);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  // The notes the open conversation (or the blank new chat) is linked to; the note open here, if it can be linked.
  const activeLinkedNotes = activeThread ? (activeThread.linkedNotes ?? []) : pendingLinkedNotes;
  const currentNote = rawContext.notePath ? normalizeLinkedPath(rawContext.notePath) : null;
  const noteThreads = currentNote ? history.threads.filter((t) => t.linkedNotes?.includes(currentNote)) : [];
  const shownThreads = currentNote && historyFilter === "note" ? noteThreads : history.threads;
  const query = noteQuery.trim().toLowerCase();
  const matchingNotes = (spaceNotes ?? []).filter(
    (n) => !query || n.title.toLowerCase().includes(query) || n.path.toLowerCase().includes(query),
  );

  return (
    <section aria-label="Ask the knowledge base" className="flex h-full min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-border-default px-3.5 py-2">
        <h2 className="text-xs font-semibold tracking-wide text-text-secondary">Ask the knowledge base</h2>
        <div className="flex items-center gap-1">
          <HeaderButton label="New chat" onClick={startNewChat} disabled={sending || !activeThread}>
            <PlusIcon />
          </HeaderButton>
          <HeaderButton
            buttonRef={linkButtonRef}
            label="Link to note"
            onClick={() => setLinkMenu((open) => !open)}
            expanded={linkMenu}
          >
            <span className="relative flex">
              <LinkNoteIcon />
              {activeLinkedNotes.length > 0 && (
                <span aria-hidden className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full bg-accent" />
              )}
            </span>
          </HeaderButton>
          <Popover
            anchor={linkButtonRef}
            open={linkMenu}
            onClose={() => setLinkMenu(false)}
            label="Link to note"
            role="dialog"
            align="end"
            className="w-72"
          >
            <div className="border-b border-border-default px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              Link conversation to notes
            </div>
            {currentNote && !activeLinkedNotes.includes(currentNote) && (
              <button
                type="button"
                onClick={() => toggleActiveNoteLink(currentNote)}
                className="flex w-full items-center gap-1.5 border-b border-border-default px-2.5 py-2 text-left text-xs font-medium text-accent hover:bg-surface-hover"
              >
                <LinkNoteIcon />
                <span className="truncate">Link current note: {rawContext.noteName}</span>
              </button>
            )}
            <div className="p-1.5">
              <input
                type="search"
                value={noteQuery}
                onChange={(e) => setNoteQuery(e.target.value)}
                placeholder="Search notes…"
                aria-label="Search notes"
                autoFocus
                className="w-full rounded-md border border-border-light bg-surface-raised px-2 py-1 text-xs placeholder:text-text-muted focus:border-accent/70 focus:outline-none"
              />
            </div>
            {spaceNotes === null ? (
              <p className="px-2.5 pb-2 text-xs text-text-muted">Loading…</p>
            ) : matchingNotes.length === 0 ? (
              <p className="px-2.5 pb-2 text-xs text-text-muted">No notes found.</p>
            ) : (
              <div className="max-h-60 overflow-y-auto pb-1" role="listbox" aria-label="Notes" aria-multiselectable="true">
                {matchingNotes.map((n) => {
                  const linked = activeLinkedNotes.includes(normalizeLinkedPath(n.path));
                  return (
                    <button
                      key={n.path}
                      type="button"
                      role="option"
                      aria-selected={linked}
                      onClick={() => toggleActiveNoteLink(n.path)}
                      title={n.path}
                      className={`flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors ${
                        linked ? "bg-accent/20 text-accent-soft" : "text-text-primary hover:bg-surface-hover"
                      }`}
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">{n.title}</span>
                        <span className="truncate text-[10px] text-text-muted">{n.path}</span>
                      </span>
                      {linked && <CheckIcon className="shrink-0 text-accent" />}
                    </button>
                  );
                })}
              </div>
            )}
          </Popover>
          <HeaderButton
            buttonRef={historyButtonRef}
            label="Chat history"
            onClick={() => setHistoryMenu((open) => !open)}
            expanded={historyMenu}
          >
            <HistoryIcon />
          </HeaderButton>
          <Popover
            anchor={historyButtonRef}
            open={historyMenu}
            onClose={() => setHistoryMenu(false)}
            label="Chat history"
            role="dialog"
            align="end"
            className="w-72"
          >
            <div className="border-b border-border-default px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              Chat history
            </div>
            {currentNote && (
              <div className="flex gap-1 border-b border-border-default px-2.5 py-1.5" role="group" aria-label="Filter conversations">
                {(
                  [
                    ["all", `All (${history.threads.length})`],
                    ["note", `This note (${noteThreads.length})`],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setHistoryFilter(value)}
                    aria-pressed={historyFilter === value}
                    className={`${historyFilter === value ? "seg-on" : "seg"} !min-h-[22px] h-[22px] !px-2 !text-[10px]`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {shownThreads.length === 0 ? (
              <p className="px-2.5 py-2 text-xs text-text-muted">
                {history.threads.length === 0 ? "No past conversations yet." : "No conversations linked to this note yet."}
              </p>
            ) : (
              <div className="max-h-80 overflow-y-auto py-1">
                {shownThreads.map((thread) => (
                  <ThreadItem
                    key={thread.id}
                    thread={thread}
                    active={thread.id === history.activeId}
                    disabled={sending}
                    onOpen={() => openThread(thread.id)}
                    onDelete={() => deleteThread(thread.id)}
                  />
                ))}
              </div>
            )}
          </Popover>
          <PinButton pinned={pinned} onClick={() => onPinnedChange(!pinned)} />
          <AssistantButton label="Close AI Assistant" onClick={onCollapse} />
        </div>
      </div>

      {activeLinkedNotes.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border-default px-3.5 py-1.5" aria-label="Linked notes">
          <span className="text-[10px] font-medium uppercase tracking-wider text-text-muted">Linked:</span>
          {activeLinkedNotes.map((p) => (
            <span key={p} className="chip !gap-1 !py-0.5 !pl-1.5 !pr-1 !text-[10px]">
              <Link to={notePath(spaceId, p)} title={p} className="flex min-w-0 items-center gap-1 hover:text-accent">
                <NoteIcon />
                <span className="max-w-[9rem] truncate">{noteStem(p)}</span>
              </Link>
              <button
                type="button"
                onClick={() => toggleActiveNoteLink(p)}
                aria-label={`Unlink ${noteStem(p)}`}
                title="Unlink this note from the conversation"
                className="rounded px-0.5 leading-none text-text-muted hover:bg-surface-hover hover:text-text-primary"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col">
        {/* A plain block, its flex column inside: Chromium could keep a stale scroll range for a scrolling flex column
            as its turns were swapped. */}
        <div
          ref={scrollRef}
          data-testid="chat-messages-scroll"
          onScroll={handleMessagesScroll}
          className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3.5 py-2.5 text-xs [overflow-anchor:none]"
        >
          <div ref={contentRef} className="flex flex-col gap-2.5">
            {entries.length === 0 && (
              <p className="text-xs text-text-muted">
                Ask about your projects and notes, e.g. “What is overdue on C7801?”. Type <span className="font-mono">/</span>{" "}
                for your saved commands.
              </p>
            )}
            {activeThread?.entries.map((entry, i) =>
              entry.role === "user" ? (
                <div key={i} className="group flex max-w-[85%] flex-col items-end gap-1 self-end">
                  {!!entry.attachments?.length && (
                    <div className="flex flex-wrap justify-end gap-1">
                      {entry.attachments.map((attachment) => (
                        <AttachmentPill key={attachment.url} attachment={attachment} onOpen={() => openAttachment(attachment)} />
                      ))}
                    </div>
                  )}
                  {(entry.prompt || entry.content) && (
                    <div className="whitespace-pre-wrap rounded-lg bg-surface-active px-2.5 py-1.5 text-xs leading-relaxed">
                      {entry.prompt ? (
                        <>
                          <span className="font-mono text-accent" title={entry.prompt.instruction}>
                            {entry.prompt.command}
                          </span>
                          {entry.prompt.rest && ` ${entry.prompt.rest}`}
                        </>
                      ) : (
                        entry.content
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => editPrompt(entry)}
                    title="Edit prompt"
                    className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-text-muted opacity-60 hover:bg-surface-raised hover:text-text-primary focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <PencilIcon />
                    Edit
                  </button>
                </div>
              ) : (
                <div key={i} className="flex flex-col gap-2">
                  <div className="rounded-lg border border-border-default bg-surface-raised px-3 py-2 text-xs leading-relaxed text-text-secondary">
                    {entry.toolCalls.length > 0 && <ToolCalls calls={entry.toolCalls} />}
                    <div className="markdown" onCopy={copyCleanSelection}>
                      <ChatMarkdown content={entry.content} />
                    </div>
                    {entry.written.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {entry.written.map((path) => (
                          <Link key={path} to={notePath(spaceId, path)} className="chip" title={path}>
                            <span className="h-1.5 w-1.5 rounded-full bg-project-p5002" />
                            Wrote {path.split("/").pop()}
                          </Link>
                        ))}
                      </div>
                    )}
                    <div className="mt-2 flex items-center justify-between">
                      <span className="flex items-center gap-1 text-[11px] text-text-muted">
                        <CheckIcon className="h-3 w-3 text-project-p5002 shrink-0" />
                        Finished answering
                      </span>
                      <button
                        type="button"
                        onClick={(e) =>
                          copyReply(i, entry.content, e.currentTarget.closest(".rounded-lg")?.querySelector<HTMLElement>(".markdown"))
                        }
                        title="Copy response"
                        className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-text-muted hover:bg-surface-active hover:text-text-primary"
                      >
                        {copiedIndex === i ? <CheckIcon /> : <CopyIcon />}
                        {copiedIndex === i ? "Copied" : "Copy"}
                      </button>
                    </div>
                  </div>
                  {entry.edits.map((edit) => (
                    <EditCard
                      key={edit.path}
                      edit={edit}
                      onApprove={() => approve(activeThread.id, i, edit)}
                      onReject={() => setEditStatus(activeThread.id, i, edit.path, { state: "rejected" })}
                    />
                  ))}
                  {(entry.checkins ?? []).map((checkin, ci) => (
                    <VaultCheckinCard
                      key={`${activeThread.id}-${i}-${ci}`}
                      checkin={checkin}
                      onApprove={(comment, keepCheckedOut) => approveCheckin(activeThread.id, i, ci, checkin, comment, keepCheckedOut)}
                      onReject={() => updateCheckin(activeThread.id, i, ci, { status: { state: "rejected" } })}
                    />
                  ))}
                </div>
              ),
            )}
            {sending && <LiveActivityCard progress={liveProgress ?? NO_PROGRESS} onStop={stop} />}
            {error && <p className="text-xs text-accent">Could not get an answer ({error}).</p>}
          </div>
        </div>
        {showScrollToBottom && (
          <button
            type="button"
            data-testid="chat-scroll-to-bottom"
            aria-label="Scroll to bottom"
            title="Jump to the latest message"
            onClick={() => scrollToBottom(window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth")}
            className="absolute bottom-3 right-4 z-10 flex h-8 items-center gap-1.5 rounded-full border border-border-strong bg-surface-raised/95 pl-2.5 pr-3 text-xs font-medium text-text-primary shadow-md shadow-black/30 transition-colors hover:border-accent hover:text-accent-soft focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
          >
            <ChevronDownIcon />
            Jump to bottom
          </button>
        )}
      </div>

      <div
        className={`flex shrink-0 flex-col gap-1.5 border-t px-3.5 pb-3 pt-2 ${dragOver ? "border-accent bg-accent/5" : "border-border-default"}`}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
        }}
        onDrop={handleDrop}
        data-testid="chat-composer"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            ref={modelButtonRef}
            type="button"
            aria-haspopup="listbox"
            aria-expanded={modelMenu}
            onClick={() => setModelMenu((open) => !open)}
            disabled={sending || (!model && !models.length)}
            className="btn !min-h-[24px] h-6 gap-1.5 !px-2 !text-[11px] font-medium text-text-primary hover:bg-surface-hover"
            title="Select model"
          >
            <span className={`h-2 w-2 shrink-0 rounded-full ${model ? "bg-project-p5002" : "bg-project-neutral"}`} />
            <span className="max-w-[12rem] truncate">{model ?? "Model"}</span>
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-text-muted">
              <path d="M4 6l4 4 4-4" />
            </svg>
          </button>
          <Popover
            anchor={modelButtonRef}
            open={modelMenu}
            onClose={() => {
              setModelMenu(false);
              setRefreshNote(null);
            }}
            label="Select model"
            role="listbox"
            className="w-64 max-h-80 overflow-y-auto"
          >
            <div className="flex items-center justify-between gap-2 border-b border-border-default px-2.5 py-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">Models</span>
              <button
                type="button"
                onClick={() => void refreshModels()}
                disabled={refreshingModels || sending}
                aria-label="Refresh available models"
                title="Refresh available models"
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
              >
                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${refreshingModels ? "animate-spin" : ""}`} aria-hidden="true">
                  <path d="M13.5 8a5.5 5.5 0 1 1-1.61-3.89" />
                  <path d="M13.5 2.5v3h-3" />
                </svg>
                <span>{refreshingModels ? "Refreshing" : "Refresh"}</span>
              </button>
            </div>
            {refreshNote && (
              <p className="truncate border-b border-border-default px-2.5 py-1 text-[10px] text-text-muted" title={refreshNote} role="status">
                {refreshNote}
              </p>
            )}
            {MODEL_GROUPS.map((group, index) => {
              const names = models.filter(group.matches);
              if (!names.length) return null;
              return (
                <div key={group.label} role="group" aria-label={group.label}>
                  <div
                    className={`flex items-baseline justify-between gap-2 border-b border-border-default px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted ${
                      index > 0 ? "border-t" : ""
                    }`}
                  >
                    <span>{group.label}</span>
                    <span className="text-[10px] font-normal normal-case tracking-normal text-project-p5002">{group.badge}</span>
                  </div>
                  <div className="py-1">
                    {names.map((name) => {
                      const isSelected = name === model;
                      return (
                        <button
                          key={name}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => {
                            pickModel(name);
                            setModelMenu(false);
                            setRefreshNote(null);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors ${
                            isSelected ? "bg-accent/20 font-medium text-accent-soft" : "text-text-primary hover:bg-surface-hover"
                          }`}
                        >
                          <span className="truncate">{name}</span>
                          {isSelected && (
                            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-accent">
                              <path d="M3.5 8.5l3 3 6-6" />
                            </svg>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </Popover>
          <button
            ref={effortButtonRef}
            type="button"
            aria-haspopup="listbox"
            aria-expanded={effortMenu}
            onClick={() => setEffortMenu((open) => !open)}
            disabled={sending}
            className="btn !min-h-[24px] h-6 gap-1 !px-2 !text-[11px] font-medium text-text-primary hover:bg-surface-hover"
            title="Reasoning effort"
          >
            <BrainIcon />
            <span>{effort === "auto" ? "Auto" : EFFORTS.find((e) => e.value === effort)?.label}</span>
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-text-muted">
              <path d="M4 6l4 4 4-4" />
            </svg>
          </button>
          <Popover
            anchor={effortButtonRef}
            open={effortMenu}
            onClose={() => setEffortMenu(false)}
            label="Reasoning effort"
            role="listbox"
            className="w-60"
          >
            <div className="border-b border-border-default px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              Reasoning effort
            </div>
            <div className="py-1">
              {EFFORTS.map((option) => {
                const isSelected = option.value === effort;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      pickEffort(option.value);
                      setEffortMenu(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors ${
                      isSelected ? "bg-accent/20 text-accent-soft" : "text-text-primary hover:bg-surface-hover"
                    }`}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="font-medium">{option.label}</span>
                      <span className="truncate text-text-muted">{option.hint}</span>
                    </span>
                    {isSelected && (
                      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-accent">
                        <path d="M3.5 8.5l3 3 6-6" />
                      </svg>
                    )}
                  </button>
                );
              })}
            </div>
          </Popover>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Access to notes">
            {MODES.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                onClick={() => setMode(value)}
                aria-pressed={mode === value}
                className={`${mode === value ? "seg-on" : "seg"} !min-h-[22px] h-[22px] !px-2 !text-[10px]`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            data-testid="cad-mode-toggle"
            aria-pressed={cadMode}
            disabled={sending}
            onClick={() => setCadMode((v) => !v)}
            title="Enable Autodesk Inventor & Vault CAD tools"
            className={`inline-flex h-[22px] items-center gap-1 rounded-full border px-2 text-[10px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              cadMode
                ? "border-accent/60 bg-accent/15 font-semibold text-accent-soft"
                : "border-border-strong bg-surface-panel font-medium text-text-secondary hover:text-text-primary"
            }`}
          >
            <CadCubeIcon active={cadMode} />
            <span>CAD</span>
          </button>
          <button
            type="button"
            onClick={startNewChat}
            disabled={sending || !activeThread}
            className="ml-auto rounded px-1.5 py-0.5 text-[11px] text-text-muted hover:bg-surface-raised hover:text-text-primary disabled:opacity-40"
          >
            New chat
          </button>
        </div>
        <div className="flex flex-wrap gap-1">
          <span className="chip !px-2 !py-0.5 !text-[10px]">Space: {space?.name ?? "…"}</span>
          {rawContext.isNote ? (
            <>
              {excludeOpenNote ? (
                <button
                  type="button"
                  data-testid="include-note-context"
                  aria-pressed={true}
                  aria-label={`Include ${rawContext.noteName} in chat context`}
                  title="Currently open note is excluded from assistant context — click to include it again"
                  onClick={() => setExcludeOpenNote(false)}
                  className="chip !gap-1 border-dashed !px-2 !py-0.5 !text-[10px] text-text-muted hover:text-text-primary"
                >
                  <span className="max-w-[10rem] truncate line-through opacity-75">{rawContext.noteName}</span>
                  <span className="text-accent">excluded · +</span>
                </button>
              ) : (
                <span className="chip !gap-1 !py-0.5 !pl-2 !pr-1 !text-[10px]">
                  <span className="max-w-[12rem] truncate">Note: {rawContext.noteName}</span>
                  <button
                    type="button"
                    data-testid="exclude-note-context"
                    aria-label={`Exclude ${rawContext.noteName} from chat context`}
                    title="Exclude currently open note from assistant context"
                    onClick={() => setExcludeOpenNote(true)}
                    className="rounded px-0.5 leading-none text-text-muted hover:bg-surface-hover hover:text-text-primary"
                  >
                    ×
                  </button>
                </span>
              )}
              {taskId !== null && <span className="chip !px-2 !py-0.5 !text-[10px]">Context: Task #{taskId}</span>}
            </>
          ) : (
            <span className="chip !px-2 !py-0.5 !text-[10px]">Context: {context.label}</span>
          )}
          <span className="chip !px-2 !py-0.5 !text-[10px]">{MODE_CHIP[mode]}</span>
          {cadMode && (
            <span
              data-testid="cad-mode-chip"
              className={`chip !gap-1 !px-2 !py-0.5 !text-[10px] font-medium ${
                space?.mcp_settings?.inventor_vault?.enabled === false
                  ? "border-dashed text-text-muted"
                  : "border-accent/50 bg-accent/10 text-accent-soft"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${space?.mcp_settings?.inventor_vault?.enabled === false ? "bg-project-neutral" : "bg-accent"}`}
                aria-hidden
              />
              {cadModeChip(mode, space?.mcp_settings?.inventor_vault)}
            </span>
          )}
        </div>
        {(pendingAttachments.length > 0 || uploading.length > 0) && (
          <div className="flex flex-wrap gap-1" aria-label="Attached files">
            {pendingAttachments.map((attachment) => (
              <AttachmentPill
                key={attachment.url}
                attachment={attachment}
                onOpen={() => openAttachment(attachment)}
                onRemove={() => setPendingAttachments((all) => all.filter((a) => a.url !== attachment.url))}
              />
            ))}
            {uploading.map((upload) => (
              <span key={upload.id} role="status" className="chip !px-2 !py-0.5 !text-[11px] text-text-muted">
                <SpinnerIcon />
                <span className="max-w-[10rem] truncate">{upload.name}</span>
              </span>
            ))}
          </div>
        )}
        {attachError && <p className="text-[11px] text-accent">{attachError}</p>}
        <div className="relative flex items-end gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            aria-label="Attach files"
            onChange={(e) => {
              void attachFiles(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            aria-label="Attach files"
            title="Attach files (or drop or paste them here)"
            className="flex h-9 w-7 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-raised hover:text-text-primary"
          >
            <PaperclipIcon />
          </button>
          {menuItems.length > 0 && (
            <CommandMenu items={menuItems} highlighted={highlighted} onPick={pickCommand} onHover={setMenuIndex} />
          )}
          <label className="flex-1">
            <span className="sr-only">Ask a question</span>
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => changeInput(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              rows={multiline ? 3 : 1}
              placeholder="Ask, or type / for commands"
              className="block max-h-40 min-h-9 w-full resize-none rounded-lg border border-border-light bg-surface-raised px-2.5 py-1.5 text-xs leading-5 placeholder:text-text-muted focus:border-accent/70 focus:outline-none"
              aria-autocomplete="list"
              aria-expanded={menuItems.length > 0}
            />
          </label>
          {sending ? (
            <button
              type="button"
              onClick={stop}
              className="btn !min-h-9 h-9 gap-1 border-accent/40 bg-accent/10 !px-2.5 !text-xs text-accent hover:bg-accent/20"
            >
              <StopIcon />
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={send}
              disabled={(!input.trim() && !pendingAttachments.length) || uploading.length > 0}
              aria-label="Send"
              title="Send"
              className="btn-primary !min-h-9 h-9 w-9 shrink-0 !rounded-full !p-0"
            >
              <SendChevronIcon />
            </button>
          )}
        </div>
      </div>
      {openedAttachment && (
        <MediaLightbox src={openedAttachment.url} title={openedAttachment.name} onClose={() => setOpenedAttachment(null)} />
      )}
    </section>
  );
}

const IMAGE_SUFFIX_RE = /\.(png|jpe?g|gif|webp)$/i;

/** Whether an attachment is an image, which the lightbox shows. */
function isImageAttachment(attachment: ChatAttachment): boolean {
  return !!attachment.content_type?.startsWith("image/") || IMAGE_SUFFIX_RE.test(new URL(attachment.url, window.location.href).pathname);
}

/** A file's size, e.g. "820 B", "14 KB" or "2.3 MB". */
function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** An attached file: its icon, name and size, opened on click; with a × to remove it, in the composer. */
function AttachmentPill({ attachment, onOpen, onRemove }: { attachment: ChatAttachment; onOpen: () => void; onRemove?: () => void }) {
  const kind = isPdfUrl(attachment.url) ? "pdf" : isImageAttachment(attachment) ? "image" : "file";
  return (
    <span className="chip !gap-1 !px-1.5 !py-0.5 !text-[11px]" data-attachment={attachment.name}>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Open ${attachment.name}`}
        title={`Open ${attachment.name}`}
        className="flex min-w-0 items-center gap-1 hover:text-text-primary"
      >
        <FileIcon kind={kind} />
        <span className="max-w-[10rem] truncate">{attachment.name}</span>
        {attachment.size != null && <span className="shrink-0 text-text-muted">{fileSize(attachment.size)}</span>}
      </button>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${attachment.name}`}
          title="Remove"
          className="ml-0.5 rounded px-0.5 text-text-muted hover:bg-surface-active hover:text-text-primary"
        >
          ×
        </button>
      )}
    </span>
  );
}

function FileIcon({ kind }: { kind: "pdf" | "image" | "file" }) {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${kind === "pdf" ? "text-accent" : "text-text-muted"}`} aria-hidden>
      {kind === "image" ? (
        <>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="9" cy="9" r="2" />
          <path d="M21 15l-5-5L5 21" />
        </>
      ) : (
        <>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
        </>
      )}
    </svg>
  );
}

function PaperclipIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

const MODE_CHIP: Record<AccessMode, string> = {
  read_only: "Notes: read only",
  ask_first: "Notes: asks before writing",
  write_directly: "Notes: read and write",
};

const CAD_MODE_CHIP: Record<AccessMode, string> = {
  read_only: "CAD: read & inspect",
  ask_first: "CAD: rules & proposals",
  write_directly: "CAD: live Inventor & Vault",
};

/**
 * The CAD context chip, following the space's Autodesk Inventor & Vault link (Space preferences → MCP servers): off when
 * the link is disabled there, and without Vault when the space works in an Inventor working folder.
 */
function cadModeChip(mode: AccessMode, inventorVault: InventorVaultMcpSettings | undefined): string {
  if (inventorVault?.enabled === false) return "CAD: disabled in MCP servers";
  if (mode === "write_directly" && inventorVault?.use_vault === false) return "CAD: live Inventor";
  return CAD_MODE_CHIP[mode];
}

function CadCubeIcon({ active = false, className = "shrink-0" }: { active?: boolean; className?: string }) {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <polygon
        points="8,1.5 14,5 8,8.5 2,5"
        fill={active ? "currentColor" : "none"}
        fillOpacity={active ? "0.28" : undefined}
      />
      <path d="M2 5v6l6 3.5 6-3.5V5" />
      <path d="M8 8.5v6" />
    </svg>
  );
}

function WarningTriangleIcon({ className = "h-3.5 w-3.5 shrink-0 text-accent" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d="M8 2.2L14.2 13H1.8L8 2.2z" />
      <path d="M8 6.2v3.3" />
      <circle cx="8" cy="11.3" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

function BrainIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-text-muted" aria-hidden>
      <path d="M9.5 3A2.5 2.5 0 0 0 7 5.5v.1A3 3 0 0 0 4.5 10a3 3 0 0 0 .4 5.4A3 3 0 0 0 9.5 19a2.5 2.5 0 0 0 2.5-2.5v-11A2.5 2.5 0 0 0 9.5 3z" />
      <path d="M14.5 3A2.5 2.5 0 0 1 17 5.5v.1a3 3 0 0 1 2.5 4.4 3 3 0 0 1-.4 5.4 3 3 0 0 1-4.6 3.6 2.5 2.5 0 0 1-2.5-2.5" />
    </svg>
  );
}

function SendChevronIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      <path d="M6 3.5l4.5 4.5L6 12.5" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      <path d="M3.5 6l4.5 4.5L12.5 6" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function CheckIcon({ className = "shrink-0 text-project-p5002" }: { className?: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M3.5 8.5l3 3 6-6" />
    </svg>
  );
}

function SpinnerIcon({ className = "h-3 w-3 shrink-0 animate-spin text-accent" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={className} aria-hidden>
      <circle cx="8" cy="8" r="6" strokeOpacity="0.25" />
      <path d="M14 8a6 6 0 0 0-6-6" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" className="shrink-0" aria-hidden>
      <rect x="3" y="3" width="10" height="10" rx="1.5" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  );
}

function LinkNoteIcon() {
  return (
    <svg aria-hidden width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 1.75H4.25a1 1 0 0 0-1 1v10.5a1 1 0 0 0 1 1H7" />
      <path d="M9 1.75 12.75 5.5V7" />
      <path d="M9 1.75V5.5h3.75" />
      <path d="M10.2 11.8l-.9.9a1.6 1.6 0 0 1-2.3-2.3l.9-.9" />
      <path d="M11.8 10.2l.9-.9a1.6 1.6 0 0 0-2.3-2.3l-.9.9" />
      <path d="M9.6 10.4l1-1" />
    </svg>
  );
}

function NoteIcon() {
  return (
    <svg aria-hidden width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      <path d="M9.5 1.75H4a1 1 0 0 0-1 1v10.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-8z" />
      <path d="M9.5 1.75v3.5H13" />
    </svg>
  );
}

function HistoryIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    </svg>
  );
}

function PencilIcon({ className = "shrink-0" }: { className?: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
    </svg>
  );
}

function CommandMenu({
  items,
  highlighted,
  onPick,
  onHover,
}: {
  items: SavedPrompt[];
  highlighted: number;
  onPick: (prompt: SavedPrompt) => void;
  onHover: (index: number) => void;
}) {
  return (
    <div
      role="listbox"
      aria-label="Saved commands"
      className="absolute inset-x-0 bottom-full z-20 mb-1.5 overflow-hidden rounded-xl border border-border-strong bg-surface-active p-1.5 shadow-xl shadow-black/40"
    >
      {items.map((prompt, i) => (
        <button
          key={prompt.id}
          type="button"
          role="option"
          aria-selected={i === highlighted}
          // Keep focus in the textarea.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(prompt)}
          onMouseEnter={() => onHover(i)}
          className={`flex w-full flex-col items-start gap-0.5 rounded-md px-3 py-2 text-left ${
            i === highlighted ? "bg-surface-active" : ""
          }`}
        >
          <span className="flex w-full items-baseline gap-2">
            <span className="font-mono text-xs text-accent">{prompt.command}</span>
            <span className="truncate text-xs text-text-primary">{prompt.description}</span>
          </span>
          <span className="line-clamp-1 text-[11px] text-text-muted">{prompt.instruction}</span>
        </button>
      ))}
      <div className="mx-1.5 my-1 h-px bg-border-strong" />
      <Link
        to="/space-preferences#commands"
        onMouseDown={(e) => e.preventDefault()}
        className="block rounded-md px-3 py-1.5 text-xs text-text-muted hover:bg-surface-active hover:text-text-primary"
      >
        Manage commands…
      </Link>
    </div>
  );
}

function ToolCalls({ calls }: { calls: ToolCall[] }) {
  return (
    <details className="mb-2 text-[11px] text-text-muted">
      <summary className="cursor-pointer select-none">
        Used {calls.length} tool{calls.length === 1 ? "" : "s"}
      </summary>
      <ul className="mt-1 space-y-0.5">
        {calls.map((call, i) => (
          <ToolStep key={i} name={call.name} args={call.arguments} status={call.ok ? "ok" : "error"} />
        ))}
      </ul>
    </details>
  );
}

/** One tool call, in words, with whether it is running, done or failed (its raw call in the tooltip). */
function ToolStep({ name, args, status }: { name: string; args: Record<string, unknown>; status: LiveToolCall["status"] }) {
  const { action, target } = describeToolCall(name, args);
  return (
    <li className="flex min-w-0 items-center gap-1.5" title={rawToolCall(name, args)}>
      {status === "running" ? (
        <SpinnerIcon />
      ) : status === "ok" ? (
        <CheckIcon />
      ) : (
        <span className="w-3 shrink-0 text-center leading-none text-red-400" aria-label="failed">
          ✕
        </span>
      )}
      <span className="shrink-0 text-text-secondary">{action}</span>
      {target && <span className="min-w-0 truncate font-mono text-text-muted">{target}</span>}
    </li>
  );
}

/** What the agent is doing while it answers: its current step, latest thought, steps so far and reply so far. */
function LiveActivityCard({ progress, onStop }: { progress: LiveProgress; onStop: () => void }) {
  const { thoughtSubject, thoughtText, tools, streamingText, phase } = progress;
  const running = [...tools].reverse().find((t) => t.status === "running");

  let statusText = "Thinking…";
  let badgeLabel = "Thinking";
  if (phase === "finished") {
    statusText = "Finished answering";
    badgeLabel = "Finished";
  } else if (phase === "answering") {
    statusText = "Answering…";
    badgeLabel = "Writing response";
  } else if (running) {
    const { action, target } = describeToolCall(running.name, running.arguments);
    statusText = target ? `${action}: ${target}…` : `${action}…`;
    badgeLabel = "Researching";
  } else if (thoughtSubject) {
    statusText = `${thoughtSubject}…`;
    badgeLabel = "Thinking";
  } else if (tools.length > 0) {
    badgeLabel = "Researching";
  }

  // Note blocks are carried out (or proposed) once the reply is done, not shown as text.
  const preview = streamingText.replace(/<write_note[\s\S]*?(?:<\/write_note>|$)/g, "").trim();

  return (
    <div
      className="flex flex-col gap-1.5 rounded-lg border border-border-default bg-surface-raised px-3 py-2 text-xs leading-relaxed text-text-secondary"
      aria-live="polite"
    >
      <div className="flex min-w-0 items-center gap-2">
        {phase === "finished" ? (
          <CheckIcon className="h-3.5 w-3.5 text-project-p5002 shrink-0" />
        ) : phase === "answering" ? (
          <PencilIcon className="h-3.5 w-3.5 text-accent animate-pulse shrink-0" />
        ) : (
          <SpinnerIcon className="h-3 w-3 shrink-0 animate-spin text-accent" />
        )}
        <span
          className={`min-w-0 truncate text-xs ${
            phase === "finished"
              ? "font-medium text-project-p5002"
              : phase === "answering"
                ? "font-semibold text-text-primary"
                : "font-medium text-text-primary"
          }`}
        >
          {statusText}
        </span>
        <span
          className={`chip text-[10px] ${
            phase === "finished"
              ? "bg-project-p5002/15 text-project-p5002"
              : phase === "answering"
                ? "bg-accent/15 text-accent"
                : "bg-surface-active text-text-muted"
          }`}
        >
          {badgeLabel}
        </span>
        {tools.length > 0 && phase === "thinking" && (
          <span className="shrink-0 text-[10px] text-text-muted">
            {tools.length} step{tools.length === 1 ? "" : "s"}
          </span>
        )}
        {phase !== "finished" && (
          <button
            type="button"
            onClick={onStop}
            className="ml-auto flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-text-muted hover:bg-surface-active hover:text-text-primary"
          >
            <StopIcon />
            Stop
          </button>
        )}
      </div>
      {thoughtText && phase === "thinking" && (
        <div className="markdown line-clamp-2 border-l-2 border-accent/40 pl-2 text-[11px] text-text-muted" onCopy={copyCleanSelection}>
          <ChatMarkdown content={thoughtText} />
        </div>
      )}
      {tools.length > 0 && (
        <ul className="max-h-36 space-y-1 overflow-y-auto border-t border-border-default/60 pt-1.5 text-[11px]">
          {tools.map((tool, i) => (
            <ToolStep key={`${tool.id}-${i}`} name={tool.name} args={tool.arguments} status={tool.status} />
          ))}
        </ul>
      )}
      {preview ? (
        <div className="markdown border-t border-border-default pt-2" onCopy={copyCleanSelection}>
          <ChatMarkdown content={preview} streaming={phase !== "finished"} />
          {phase === "answering" && (
            <span className="inline-block text-accent animate-pulse ml-0.5 select-none" aria-hidden="true">
              ●
            </span>
          )}
        </div>
      ) : (
        phase === "answering" && (
          <div className="border-t border-border-default pt-2 text-[11px] text-text-muted italic flex items-center gap-1.5">
            <span>Writing response…</span>
            <span className="inline-block text-accent animate-pulse select-none" aria-hidden="true">
              ●
            </span>
          </div>
        )
      )}
    </div>
  );
}

const EDIT_STATUS: Record<EditStatus["state"], { label: string; dot: string }> = {
  pending: { label: "Waiting for approval", dot: "bg-accent" },
  applying: { label: "Saving…", dot: "bg-accent" },
  applied: { label: "Written to note", dot: "bg-project-p5002" },
  rejected: { label: "Rejected", dot: "bg-project-neutral" },
  error: { label: "Could not save", dot: "bg-red-400" },
};

function EditCard({ edit, onApprove, onReject }: { edit: Edit; onApprove: () => void; onReject: () => void }) {
  const { state } = edit.status;
  const isNew = edit.previous_content === null;
  const before = isNew ? "" : noteText(edit.previous_content ?? "", edit.previous_frontmatter ?? {});
  const after = noteText(edit.content, edit.frontmatter);

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border-light bg-surface-panel px-3.5 py-3 text-xs text-text-secondary">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-text-muted">{isNew ? "NEW NOTE" : "NOTE EDIT"}</span>
        <span className="chip">
          <span className={`h-2 w-2 rounded-full ${EDIT_STATUS[state].dot}`} />
          {EDIT_STATUS[state].label}
        </span>
      </div>
      <div className="break-all font-mono text-xs text-text-muted">{edit.path.split("/").join(" / ")}</div>
      <details open={state === "pending"} className="text-xs">
        <summary className="cursor-pointer select-none text-text-muted">Changes</summary>
        <div className="mt-1.5 overflow-hidden rounded-lg border border-border-default bg-background">
          <Diff before={before} after={after} />
        </div>
      </details>
      {edit.status.state === "error" && <span className="text-xs text-accent">{edit.status.message}</span>}
      {(state === "pending" || state === "applying" || state === "error") && (
        <div className="flex gap-2">
          <button type="button" onClick={onApprove} disabled={state === "applying"} className="btn-primary">
            {state === "applying" ? "Saving…" : "Approve"}
          </button>
          <button type="button" onClick={onReject} disabled={state === "applying"} className="btn">
            Reject
          </button>
        </div>
      )}
    </div>
  );
}

const CHECKIN_STATUS: Record<EditStatus["state"], { label: string; dot: string }> = {
  pending: { label: "Waiting for approval", dot: "bg-accent" },
  applying: { label: "Checking in…", dot: "bg-accent" },
  applied: { label: "Checked in", dot: "bg-project-p5002" },
  rejected: { label: "Rejected", dot: "bg-project-neutral" },
  error: { label: "Could not check in", dot: "bg-red-400" },
};

function normCadPath(path: string): string {
  return path.replace(/\\/g, "/").trim().toLowerCase();
}

function cadExtensionBadge(file: VaultCheckinFileItem): { label: string; className: string } {
  const source = file.vault_path ?? file.path;
  const match = /\.[a-z0-9]+$/i.exec(source);
  const ext = match ? match[0].toUpperCase() : "";
  const label = ext || file.kind.replace(/_/g, " ").toUpperCase();
  if (ext === ".IPT" || file.kind === "part" || file.kind === "derived_part") {
    return { label, className: "border-project-c7801/50 bg-project-c7801/15 text-project-c7801" };
  }
  if (ext === ".IAM" || file.kind === "assembly") {
    return { label, className: "border-accent/55 bg-accent/15 text-accent-soft" };
  }
  if (ext === ".DWG" || ext === ".IDW" || file.kind === "drawing") {
    return { label, className: "border-project-r5301/50 bg-project-r5301/15 text-project-r5301" };
  }
  return { label, className: "border-border-strong bg-surface-raised text-text-muted" };
}

function VaultCheckinCard({
  checkin,
  onApprove,
  onReject,
}: {
  checkin: VaultCheckin;
  onApprove: (comment: string, keepCheckedOut: boolean) => void;
  onReject: () => void;
}) {
  const { state } = checkin.status;
  const [comment, setComment] = useState(checkin.comment);
  const [keepCheckedOut, setKeepCheckedOut] = useState(checkin.keep_checked_out);
  const locked = state === "applying" || state === "applied" || state === "rejected";
  const dirtySet = useMemo(() => new Set((checkin.dirty_documents ?? []).map(normCadPath)), [checkin.dirty_documents]);
  const resultByPath = useMemo(() => {
    const map = new Map<string, VaultCheckinResultItem>();
    for (const item of checkin.results ?? []) {
      map.set(normCadPath(item.path), item);
      if (item.vault_path) map.set(normCadPath(item.vault_path), item);
    }
    return map;
  }, [checkin.results]);

  return (
    <div
      data-testid="vault-checkin-card"
      className={`flex flex-col gap-2.5 rounded-xl border bg-surface-panel px-3.5 py-3 text-xs text-text-secondary ${
        state === "pending" ? "border-accent/50" : "border-border-light"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium tracking-wider text-text-muted">
          <CadCubeIcon active={state === "pending" || state === "applying"} className="shrink-0 text-accent" />
          VAULT CHECK-IN
        </span>
        <span className="chip">
          <span className={`h-2 w-2 rounded-full ${CHECKIN_STATUS[state].dot}`} />
          {CHECKIN_STATUS[state].label}
        </span>
      </div>

      {checkin.warnings.length > 0 && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-accent/45 bg-accent/10 px-2.5 py-2 text-[11px] text-accent-soft"
        >
          <WarningTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
          <ul className="min-w-0 flex-1 space-y-0.5">
            {checkin.warnings.map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      <ol className="divide-y divide-border-default/60 overflow-hidden rounded-lg border border-border-default bg-background">
        {checkin.files.map((file, idx) => {
          const badge = cadExtensionBadge(file);
          const displayPath = file.vault_path ?? file.path;
          const isDirty = dirtySet.has(normCadPath(file.path));
          const notCheckedOut = file.checked_out_to_me === false;
          const result =
            resultByPath.get(normCadPath(file.path)) ?? (file.vault_path ? resultByPath.get(normCadPath(file.vault_path)) : undefined);
          const versionText =
            state === "applied" && result?.version != null
              ? `v${result.version}`
              : file.is_new
                ? "New file"
                : file.current_version != null
                  ? `v${file.current_version} -> v${file.current_version + 1}`
                  : null;
          const linkCount = file.child_vault_paths.length;

          return (
            <li key={`${file.path}-${idx}`} className="flex flex-col gap-1 px-2.5 py-2">
              <div className="flex items-start gap-2">
                {checkin.files.length > 1 && (
                  <span className="mt-0.5 shrink-0 font-mono text-[10px] text-text-muted">{idx + 1}.</span>
                )}
                <span
                  className={`mt-0.5 shrink-0 rounded border px-1.5 py-px font-mono text-[10px] font-semibold leading-4 ${badge.className}`}
                >
                  {badge.label}
                </span>
                <span className="min-w-0 flex-1 break-all font-mono text-[11px] leading-snug text-text-primary" title={file.path}>
                  {displayPath}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pl-0.5 font-mono text-[10px] text-text-muted">
                {versionText && (
                  <span
                    className={`rounded border px-1.5 py-px ${
                      state === "applied" && result?.version != null
                        ? "border-project-p5002/45 bg-project-p5002/10 text-project-p5002"
                        : "border-border-default bg-surface-raised text-text-secondary"
                    }`}
                  >
                    {versionText}
                  </span>
                )}
                {linkCount > 0 && (
                  <span
                    className="rounded border border-border-default bg-surface-raised px-1.5 py-px text-text-secondary"
                    title={file.child_vault_paths.join("\n")}
                  >
                    {linkCount} CAD link{linkCount === 1 ? "" : "s"}
                  </span>
                )}
                {isDirty && (
                  <span className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-1.5 py-px font-sans font-medium text-accent-soft">
                    <WarningTriangleIcon className="h-3 w-3 shrink-0 text-accent" />
                    Unsaved in Inventor
                  </span>
                )}
                {notCheckedOut && (
                  <span className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-1.5 py-px font-sans font-medium text-accent-soft">
                    <WarningTriangleIcon className="h-3 w-3 shrink-0 text-accent" />
                    Not checked out to you
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      <div className="flex flex-col gap-2">
        <label className="flex flex-col gap-1">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-text-muted">Check-in comment</span>
          <input
            type="text"
            data-testid="vault-checkin-comment"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            disabled={locked}
            placeholder="Describe what changed for Vault history…"
            className="w-full rounded-lg border border-border-light bg-background px-2.5 py-1.5 text-xs text-text-primary placeholder:text-text-muted focus:border-accent/70 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
        </label>
        <label className="flex w-fit cursor-pointer items-center gap-2 text-xs text-text-secondary">
          <input
            type="checkbox"
            data-testid="vault-checkin-keep"
            checked={keepCheckedOut}
            onChange={(e) => setKeepCheckedOut(e.target.checked)}
            disabled={locked}
            className="h-3.5 w-3.5 rounded border-border-light accent-accent disabled:cursor-not-allowed disabled:opacity-60"
          />
          <span>Keep checked out</span>
        </label>
      </div>

      {checkin.status.state === "error" && (
        <div
          role="alert"
          className="rounded-lg border border-red-400/45 bg-red-400/10 px-2.5 py-1.5 text-xs text-red-700 dark:text-red-300"
        >
          {checkin.status.message}
        </div>
      )}

      {(state === "pending" || state === "applying" || state === "error") && (
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="vault-checkin-approve"
            onClick={() => onApprove(comment, keepCheckedOut)}
            disabled={state === "applying"}
            className="btn-primary !min-h-9 !px-3.5 !text-xs"
          >
            {state === "applying" ? "Checking in…" : "Approve Check-In"}
          </button>
          <button
            type="button"
            data-testid="vault-checkin-reject"
            onClick={onReject}
            disabled={state === "applying"}
            className="btn !min-h-9 !px-3 !text-xs"
          >
            Reject
          </button>
        </div>
      )}
    </div>
  );
}

/** The note as it reads on disk: a simple front-matter block, then the content. */
function noteText(content: string, frontmatter: Frontmatter): string {
  const keys = Object.keys(frontmatter);
  if (keys.length === 0) return content;
  const lines = keys.map((k) => {
    const v = frontmatter[k];
    return `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`;
  });
  return `---\n${lines.join("\n")}\n---\n${content}`;
}

type DiffLine = { kind: "same" | "add" | "del"; text: string };

/** Line diff via longest common subsequence; notes are small enough for the O(n·m) table. */
function diffLines(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after.split("\n");
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: "del", text: a[i++] });
    } else {
      out.push({ kind: "add", text: b[j++] });
    }
  }
  while (i < a.length) out.push({ kind: "del", text: a[i++] });
  while (j < b.length) out.push({ kind: "add", text: b[j++] });
  return out;
}

const LINE_STYLE: Record<DiffLine["kind"], string> = {
  same: "text-text-muted",
  add: "bg-project-p5002/10 text-project-p5002",
  del: "bg-red-400/10 text-red-300 line-through decoration-red-400/40",
};
const LINE_MARK: Record<DiffLine["kind"], string> = { same: " ", add: "+", del: "−" };

function Diff({ before, after }: { before: string; after: string }) {
  const lines = diffLines(before, after);
  // Show changed lines with a little context; fold long unchanged stretches.
  const near = lines.map((_, idx) =>
    lines.slice(Math.max(0, idx - CONTEXT_LINES), idx + CONTEXT_LINES + 1).some((l) => l.kind !== "same"),
  );
  const rows: ({ fold: number } | DiffLine)[] = [];
  lines.forEach((line, idx) => {
    if (near[idx]) rows.push(line);
    else if (rows.length > 0 && "fold" in rows[rows.length - 1]) (rows[rows.length - 1] as { fold: number }).fold++;
    else rows.push({ fold: 1 });
  });

  return (
    <pre className="max-h-56 overflow-auto overscroll-y-auto py-1 font-mono text-xs leading-5">
      {rows.map((row, idx) =>
        "fold" in row ? (
          <div key={idx} className="px-3 text-text-muted/70">
            ⋯ {row.fold} unchanged line{row.fold === 1 ? "" : "s"}
          </div>
        ) : (
          <div key={idx} className={`whitespace-pre-wrap px-3 ${LINE_STYLE[row.kind]}`}>
            {LINE_MARK[row.kind]} {row.text}
          </div>
        ),
      )}
    </pre>
  );
}

/** A square icon button in the chat's header, beside the pin. */
function HeaderButton({
  label,
  onClick,
  disabled = false,
  expanded,
  buttonRef,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  expanded?: boolean;
  buttonRef?: RefObject<HTMLButtonElement>;
  children: ReactNode;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-haspopup={expanded === undefined ? undefined : "dialog"}
      aria-expanded={expanded}
      title={label}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border-light bg-surface-raised text-text-secondary hover:text-text-primary disabled:opacity-40 disabled:hover:text-text-secondary"
    >
      {children}
    </button>
  );
}

/** A past conversation in the chat history: opens it, or deletes it. */
function ThreadItem({
  thread,
  active,
  disabled,
  onOpen,
  onDelete,
}: {
  thread: ChatThread;
  active: boolean;
  disabled: boolean;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const count = thread.entries.length;
  return (
    <div
      className={`group flex items-center gap-1 rounded transition-colors ${
        active ? "bg-accent/20" : "hover:bg-surface-hover"
      }`}
    >
      <button
        type="button"
        aria-current={active || undefined}
        onClick={onOpen}
        disabled={disabled}
        className="flex min-w-0 flex-1 flex-col items-start gap-0.5 px-2.5 py-1.5 text-left disabled:cursor-default"
      >
        <span className={`w-full truncate text-xs ${active ? "font-medium text-accent-soft" : "text-text-primary"}`}>
          {thread.title}
        </span>
        <span className="flex w-full items-center gap-1.5 text-[11px] text-text-muted">
          <span className="shrink-0">
            {relativeTime(thread.updatedAt)} · {count} message{count === 1 ? "" : "s"}
          </span>
          {!!thread.linkedNotes?.length && (
            <span className="flex min-w-0 items-center gap-0.5 text-accent-soft" title={thread.linkedNotes.join("\n")}>
              <NoteIcon />
              <span className="truncate">
                {noteStem(thread.linkedNotes[0])}
                {thread.linkedNotes.length > 1 && ` +${thread.linkedNotes.length - 1}`}
              </span>
            </span>
          )}
        </span>
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
        disabled={disabled && active}
        aria-label={`Delete “${thread.title}”`}
        title="Delete conversation"
        className="mr-1 shrink-0 rounded p-1 text-text-muted opacity-60 hover:bg-surface-active hover:text-red-400 focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-20 disabled:hover:bg-transparent disabled:hover:text-text-muted"
      >
        <TrashIcon />
      </button>
    </div>
  );
}

/** Toggles whether the chat stays expanded when a task opens. */
function PinButton({ pinned, onClick }: { pinned: boolean; onClick: () => void }) {
  const label = pinned ? "Unpin chat" : "Pin chat (keep open when a task opens)";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pinned}
      aria-label={label}
      title={label}
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${
        pinned
          ? "border-accent/60 bg-surface-active text-accent"
          : "border-border-light bg-surface-raised text-text-secondary hover:text-text-primary"
      }`}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill={pinned ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 17v5" />
        <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
      </svg>
    </button>
  );
}
