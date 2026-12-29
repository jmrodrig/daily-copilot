import { useEffect, useRef } from "react";

import { ApiError, downscaleImage, errorDetail, getJson, sendJson, uploadImage } from "./api";
import { reportFetch } from "./connection";
import { apiUrl } from "./platform";

// Shapes of POST /api/chat/stream, POST /api/notes/apply-edit and GET/PUT /api/chat/history: the desktop's own (see
// desktop/src/components/CopilotChat.tsx), so a conversation started on either device carries on on the other.

export type AccessMode = "read_only" | "ask_first" | "write_directly";
export type Effort = "auto" | "low" | "medium" | "high";
type Frontmatter = Record<string, unknown>;

export type ProposedEdit = {
  path: string;
  content: string;
  frontmatter: Frontmatter;
  previous_content: string | null;
  previous_frontmatter: Frontmatter | null;
  base_hash: string | null;
};
export type EditStatus = { state: "pending" } | { state: "applying" } | { state: "applied" } | { state: "rejected" } | { state: "error"; message: string; conflict?: boolean };
export type Edit = ProposedEdit & { status: EditStatus };
export type ToolCall = { name: string; arguments: Record<string, unknown>; ok: boolean };
export type ChatResponse = {
  reply: string;
  proposed_edits: ProposedEdit[];
  proposed_checkins?: unknown[];
  written_paths: string[];
  tool_calls: ToolCall[];
};

export type StreamEvent =
  | { type: "thought"; subject: string | null; text: string }
  | { type: "tool_start"; id: string; name: string; arguments: Record<string, unknown> | null }
  | { type: "tool_end"; id: string; name: string; ok: boolean }
  | { type: "text_delta"; delta: string }
  | { type: "done"; response: ChatResponse }
  | { type: "error"; detail: string; status_code: number };
export type ProgressEvent = Exclude<StreamEvent, { type: "done" } | { type: "error" }>;

export type LiveToolCall = { id: string; name: string; arguments: Record<string, unknown>; status: "running" | "ok" | "error" };
export type LiveProgress = {
  thoughtSubject: string | null;
  thoughtText: string | null;
  tools: LiveToolCall[];
  streamingText: string;
  /** A thought or tool call came after the last text, so the next text starts a new paragraph. */
  textBroken: boolean;
  phase: "thinking" | "answering";
};
export const NO_PROGRESS: LiveProgress = { thoughtSubject: null, thoughtText: null, tools: [], streamingText: "", textBroken: false, phase: "thinking" };

export function progressWith(progress: LiveProgress, event: ProgressEvent): LiveProgress {
  switch (event.type) {
    case "thought":
      return { ...progress, thoughtSubject: event.subject, thoughtText: event.text || null, textBroken: true, phase: "thinking" };
    case "tool_start":
      return { ...progress, tools: [...progress.tools, { id: event.id, name: event.name, arguments: event.arguments ?? {}, status: "running" }], textBroken: true, phase: "thinking" };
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
      const joined = progress.textBroken && text && !text.endsWith("\n") ? `${text}\n\n${event.delta}` : text + event.delta;
      return { ...progress, streamingText: joined, textBroken: false, phase: "answering" };
    }
  }
}

/** A saved prompt used at the start of a message, e.g. "/prep Friday design review". */
export type UsedPrompt = { command: string; instruction: string; rest: string };
/** A file attached to a question, stored in the space's assets. */
export type ChatAttachment = { name: string; url: string; size?: number | null; content_type?: string | null };
export type ChatEntry =
  | { role: "user"; content: string; prompt: UsedPrompt | null; context: string | null; attachments?: ChatAttachment[]; [key: string]: unknown }
  // `checkins` (Vault check-ins) is the desktop's: kept verbatim, never edited here.
  | { role: "assistant"; content: string; edits: Edit[]; checkins?: unknown[]; written: string[]; toolCalls: ToolCall[]; [key: string]: unknown };
/** A conversation; `linkedNotes` are the notes it is linked to (paths in content/). Unknown fields ride along untouched. */
export type ChatThread = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  entries: ChatEntry[];
  linkedNotes?: string[];
  /** The note chosen as context for this conversation (kept so a reload restores the pill). */
  contextNote?: string | null;
  [key: string]: unknown;
};
export type ChatHistoryResponse = { space_id: number; threads: ChatThread[]; active_id: string | null };
export type SavedPrompt = { id: number; command: string; space_id: number; description: string | null; instruction: string; whiteboard?: unknown; created_at?: string };

// ---- Persisted choices (the desktop's own keys) --------------------------------------------------------------------------
export const MODES: { value: AccessMode; label: string; hint: string }[] = [
  { value: "read_only", label: "Read only", hint: "Co-Pilot can read your notes but never changes them." },
  { value: "ask_first", label: "Ask first", hint: "Edits are proposed; you approve each one." },
  { value: "write_directly", label: "Write directly", hint: "Co-Pilot saves its edits straight to your notes." },
];
export const EFFORTS: { value: Effort; label: string; hint: string }[] = [
  { value: "auto", label: "Auto", hint: "Default (model's native behavior)" },
  { value: "low", label: "Low", hint: "Fast, minimal thinking" },
  { value: "medium", label: "Medium", hint: "Balanced reasoning" },
  { value: "high", label: "High", hint: "Deep reasoning & thinking budget" },
];
export const MODE_KEY = "copilot.accessMode";
export const MODEL_KEY = "copilot_chat_model";
export const EFFORT_KEY = "copilot_reasoning_effort";

export function storedMode(): AccessMode {
  const value = localStorage.getItem(MODE_KEY);
  return MODES.some((m) => m.value === value) ? (value as AccessMode) : "ask_first";
}
export function storedEffort(): Effort {
  const value = localStorage.getItem(EFFORT_KEY);
  return EFFORTS.some((e) => e.value === value) ? (value as Effort) : "auto";
}
export const storedModel = (): string | null => localStorage.getItem(MODEL_KEY) || null;

const isClaudeModel = (name: string) => name.startsWith("claude-");
/** The model picker's sections: Claude runs on the local `claude` CLI (no API key), Gemini on the Gemini API. */
export const MODEL_GROUPS: { label: string; badge: string; matches: (name: string) => boolean }[] = [
  { label: "Claude Agent", badge: "Local CLI · No API", matches: isClaudeModel },
  { label: "Gemini Agent", badge: "Gemini API", matches: (name) => !isClaudeModel(name) },
];
/** A litellm model string without its provider (`gemini/gemini-2.5-pro` -> `gemini-2.5-pro`). */
export const bareModel = (model: string) => model.split("/").pop() ?? model;

// ---- Threads --------------------------------------------------------------------------------------------------------------
export const COMMAND_RE = /^(\/[a-z0-9][a-z0-9_-]*)(?:\s+([\s\S]*))?$/i;
export const MAX_THREADS = 50;
const TITLE_LENGTH = 60;

export const isLinked = (thread: ChatThread) => (thread.linkedNotes?.length ?? 0) > 0;

/** Most recent first, keeping the latest `MAX_THREADS` unlinked ones and every one linked to a note. */
export function sortThreads(threads: ChatThread[]): ChatThread[] {
  let unlinked = 0;
  return [...threads].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).filter((thread) => isLinked(thread) || ++unlinked <= MAX_THREADS);
}

/** A linked note path, relative to content/ with forward slashes. */
export const normalizeLinkedPath = (path: string) => path.trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/^content\//i, "");
export const noteStem = (path: string) => (path.split("/").pop() ?? path).replace(/\.md$/i, "") || path;

/** The note a conversation was about: its saved context, else its first linked note, else the latest `the note X` hint on a question. */
export function contextOfThread(thread: ChatThread | null | undefined): string | null {
  if (!thread) return null;
  if (thread.contextNote !== undefined) return typeof thread.contextNote === "string" && thread.contextNote.trim() ? normalizeLinkedPath(thread.contextNote) : null;
  if (thread.linkedNotes?.length) return thread.linkedNotes[0];
  for (let i = (thread.entries?.length ?? 0) - 1; i >= 0; i--) {
    const entry = thread.entries[i];
    if (entry.role !== "user" || typeof entry.context !== "string") continue;
    const m = /^the note (.+)$/.exec(entry.context);
    if (m) return normalizeLinkedPath(m[1]);
  }
  return null;
}

function cleanLinkedNotes(paths: unknown): string[] {
  if (!Array.isArray(paths)) return [];
  const out: string[] = [];
  for (const p of paths) {
    const clean = typeof p === "string" ? normalizeLinkedPath(p) : "";
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

/** An edit (or Vault check-in) left "applying" when the page closed is back to waiting for approval. Every other field stays. */
export function sanitizeThread(thread: ChatThread): ChatThread {
  const { linkedNotes, ...rest } = thread;
  return {
    ...rest,
    ...(Array.isArray(linkedNotes) && { linkedNotes: cleanLinkedNotes(linkedNotes) }),
    entries: (thread.entries || []).map((entry) => {
      if (entry.role !== "assistant") return entry;
      const reset = <T extends { status?: { state?: string } }>(item: T): T => (item?.status?.state === "applying" ? { ...item, status: { state: "pending" } } : item);
      return {
        ...entry,
        edits: (entry.edits || []).map(reset),
        ...(Array.isArray(entry.checkins) ? { checkins: (entry.checkins as { status?: { state?: string } }[]).map(reset) } : {}),
      };
    }),
  };
}

/** Local and remote threads by id: the newer `updatedAt` wins; threads only one side has are kept. */
export function mergeThreads(local: ChatThread[], remote: ChatThread[]): ChatThread[] {
  const map = new Map<string, ChatThread>();
  for (const t of local) map.set(t.id, t);
  for (const r of remote) {
    const existing = map.get(r.id);
    if (!existing || (r.updatedAt || 0) > (existing.updatedAt || 0)) map.set(r.id, r);
  }
  return sortThreads([...map.values()]);
}

/** A conversation's title: its first question on one line, cut at a word near `TITLE_LENGTH` characters. */
export function threadTitle(entries: ChatEntry[]): string {
  const first = entries.find((entry) => entry.role === "user");
  if (!first || first.role !== "user") return "New chat";
  const text = (first.prompt ? `${first.prompt.command} ${first.prompt.rest}` : first.content).replace(/\s+/g, " ").trim() || first.attachments?.[0]?.name || "New chat";
  if (text.length <= TITLE_LENGTH) return text;
  const cut = text.slice(0, TITLE_LENGTH);
  const space = cut.lastIndexOf(" ");
  return `${(space > TITLE_LENGTH / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export const newThreadId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** What the model sees of a turn: saved prompts expanded, plus what the user did with proposed edits. */
export function historyContent(entry: ChatEntry): string {
  if (entry.role === "user") {
    const parts: string[] = [];
    if (entry.context) parts.push(`[The user is looking at ${entry.context}]`);
    if (entry.prompt) {
      parts.push(`[Saved prompt ${entry.prompt.command}]\n${entry.prompt.instruction}`);
      if (entry.prompt.rest) parts.push(`User input: ${entry.prompt.rest}`);
    } else {
      parts.push(entry.content);
    }
    return parts.join("\n\n");
  }
  const outcomes = (entry.edits || [])
    .filter((e) => e.status.state === "applied" || e.status.state === "rejected")
    .map((e) => `[The user ${e.status.state === "applied" ? "approved and saved" : "rejected"} the edit to ${e.path}]`);
  return [entry.content, ...outcomes].join("\n\n");
}

/** A message starting with a saved prompt's `/command`: the prompt that expands it (case-insensitive), else null. */
export function usedPrompt(text: string, prompts: SavedPrompt[]): UsedPrompt | null {
  const match = COMMAND_RE.exec(text.trim());
  if (!match) return null;
  const prompt = prompts.find((p) => p.command.toLowerCase() === match[1].toLowerCase());
  return prompt ? { command: prompt.command, instruction: prompt.instruction, rest: (match[2] ?? "").trim() } : null;
}

/** Saved prompts' `instruction` + the rest the user typed: what the server gets (and what `historyContent` builds from). */
export const expandPrompt = (p: UsedPrompt) => (p.rest ? `${p.instruction}\n\n${p.rest}` : p.instruction);

// ---- Events ---------------------------------------------------------------------------------------------------------------
export const CHAT_HISTORY_UPDATED = "copilot:chat-history-updated";
export const notifyChatHistoryUpdated = () => window.dispatchEvent(new Event(CHAT_HISTORY_UPDATED));
export function useChatHistoryUpdated(listener: () => void) {
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => {
    const on = () => ref.current();
    window.addEventListener(CHAT_HISTORY_UPDATED, on);
    return () => window.removeEventListener(CHAT_HISTORY_UPDATED, on);
  }, []);
}

// ---- Requests -------------------------------------------------------------------------------------------------------------
export const fetchChatHistory = (spaceId: number, notePath?: string) =>
  getJson<ChatHistoryResponse>(`/api/chat/history?space_id=${spaceId}${notePath ? `&note_path=${encodeURIComponent(notePath)}` : ""}`);
export const saveChatHistory = (spaceId: number, threads: ChatThread[], activeId: string | null) =>
  sendJson<ChatHistoryResponse>("PUT", "/api/chat/history", { space_id: spaceId, threads, active_id: activeId });
export const updateThreadLinks = (spaceId: number, threadId: string, linkedNotes: string[]) =>
  sendJson<unknown>("PATCH", `/api/chat/history/${encodeURIComponent(threadId)}/links`, { space_id: spaceId, linked_notes: linkedNotes });

export const fetchModels = () => getJson<string[]>("/api/models");
export async function refreshModels(): Promise<string[]> {
  const res = await sendJson<{ models?: string[] } | string[]>("POST", "/api/models/refresh");
  return Array.isArray(res) ? res : (res.models ?? []);
}
export const fetchPrompts = (spaceId: number) => getJson<SavedPrompt[]>(`/api/prompts?space_id=${spaceId}`);

export type ChatRequest = {
  messages: { role: string; content: string; attachments: ChatAttachment[] }[];
  access_mode: AccessMode;
  space_id: number;
  note_path: string | null;
  model?: string;
  effort: Effort;
};

/**
 * POST /api/chat/stream: the NDJSON answer, each progress event passed on as it arrives. Resolves with the final response;
 * rejects with the server's own message (an `error` event or a failed status), or an AbortError when `signal` aborts.
 */
export async function streamChat(req: ChatRequest, onEvent: (event: ProgressEvent) => void, signal: AbortSignal): Promise<ChatResponse> {
  let res: Response;
  try {
    res = await fetch(apiUrl("/api/chat/stream"), {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: req.messages,
        access_mode: req.access_mode,
        // The mobile app has no CAD mode.
        cad_mode: false,
        space_id: req.space_id,
        note_path: req.note_path,
        model: req.model ?? undefined,
        reasoning_effort: req.effort === "auto" ? null : req.effort,
      }),
    });
  } catch (err) {
    if ((err as Error)?.name !== "AbortError") reportFetch(false);
    throw err;
  }
  if (res.status < 500) reportFetch(true);
  if (!res.ok) throw new ApiError(await errorDetail(res), res.status);
  if (!res.body) throw new Error("the server sent no answer");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const handle = (line: string): ChatResponse | null => {
    if (!line.trim()) return null;
    const event = JSON.parse(line) as StreamEvent;
    if (event.type === "error") throw new Error(event.detail || "Chat failed");
    if (event.type === "done") return event.response;
    onEvent(event);
    return null;
  };
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split("\n");
    buffer = done ? "" : (lines.pop() ?? ""); // an incomplete last line waits for the rest
    // At the end of the stream the last line may have no newline: it is flushed rather than dropped.
    for (const line of lines) {
      const response = handle(line);
      if (response) return response;
    }
    if (done) throw new Error("the answer stopped before it was complete");
  }
}

/** POST /api/notes/apply-edit. A 409 means the note changed since Co-Pilot read it: `conflict` says so. */
export async function applyProposedEdit(spaceId: number, edit: ProposedEdit): Promise<void> {
  await sendJson("POST", "/api/notes/apply-edit", { space_id: spaceId, path: edit.path, content: edit.content, frontmatter: edit.frontmatter, base_hash: edit.base_hash });
}
export const isConflict = (err: unknown) => err instanceof ApiError && err.status === 409;

const RASTER = /^image\/(jpeg|png|webp|heic|heif)$/i;
/** Uploads a photo or file to the space's assets; photos are shrunk first, PDFs and other files go as they are. */
export async function uploadChatFile(spaceId: number, file: File, opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {}): Promise<ChatAttachment> {
  const body = RASTER.test(file.type) ? await downscaleImage(file) : file;
  const { url } = await uploadImage(spaceId, body, opts);
  return { name: file.name, url, size: body.size, content_type: body.type || file.type || null };
}

/** The stored content type decides; only a file saved without one is judged by its address. */
export const isImageAttachment = (a: ChatAttachment) => (a.content_type ? /^image\//i.test(a.content_type) : /\.(png|jpe?g|gif|webp|svg|heic)(\?|$)/i.test(a.url));

export const formatSize = (bytes?: number | null) => (!bytes ? "" : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

// ---- Tool calls, in words -------------------------------------------------------------------------------------------------
const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
function shortUrl(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    const path = pathname.length > 24 ? `${pathname.slice(0, 24)}…` : pathname;
    return hostname + (path === "/" ? "" : path);
  } catch {
    return url;
  }
}
/** What a tool call does, in words (the desktop's list, without the CAD/Vault tools the app doesn't have). */
export function describeToolCall(name: string, args: Record<string, unknown>): string {
  const bare = name.replace(/^mcp__\w+?__/, "");
  const text = (...values: unknown[]) => String(values.find((v) => v !== undefined && v !== null && v !== "") ?? "");
  const say = (action: string, target: string) => (target ? `${action}: "${target}"` : action);
  switch (bare) {
    case "search_local_files":
    case "Glob":
    case "glob":
      return say("Searching files", text(args.query, args.pattern, args.path));
    case "Grep":
    case "grep_search":
      return say("Searching contents", text(args.query, args.pattern));
    case "list_local_directory":
    case "list_directory":
      return say("Listing folder", basename(text(args.path, args.dir_path)));
    case "read_local_file":
    case "Read":
    case "read_file":
      return say("Reading file", basename(text(args.file_path, args.absolute_path, args.path)));
    case "search_notes":
      return say("Searching notes", text(args.query) || "recent notes");
    case "read_note":
      return say("Reading note", text(args.path));
    case "write_note":
      return say("Writing note", text(args.path));
    case "list_tasks":
      return say("Checking tasks", text(args.project) || "all projects");
    case "search_web":
    case "WebSearch":
    case "google_web_search":
      return say("Web search", text(args.query));
    case "fetch_web_page":
    case "WebFetch":
    case "web_fetch":
      return say("Reading web page", shortUrl(text(args.url)));
    default:
      return say(bare, Object.values(args).map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(", "));
  }
}
