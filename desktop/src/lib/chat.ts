import { useEffect, useRef } from "react";

import type { IllustrationScene } from "../illustrations/schema/scene";

/**
 * Events between the Co-pilot chat and the rest of the app, for conversations linked to notes (see CopilotChat and
 * the note page's linked conversations). Each is dispatched on `window` as a CustomEvent; the ones that tell of a
 * change on disk (`CHAT_HISTORY_UPDATED`, `CHAT_NOTE_RELOCATED`) also go to the app's other windows (popout notes) on
 * the `copilot:chat` BroadcastChannel, so their chats and note pages catch up. The others ask this window's chat to do
 * something (open a conversation, start a linked one, link or unlink a note), so they stay in this window.
 */

/** A space's saved conversations changed (a link, a rename followed): note pages listing them load them again. */
export const CHAT_HISTORY_UPDATED = "copilot:chat-history-updated";
/** Open a conversation in the chat (expanding the drawer). */
export const CHAT_OPEN_THREAD = "copilot:chat-open-thread";
/** Start a blank conversation linked to a note (expanding the drawer). */
export const CHAT_START_LINKED = "copilot:chat-start-linked";
/** Link a note to a conversation, or unlink it. */
export const CHAT_SET_THREAD_LINK = "copilot:chat-set-thread-link";
/** A note (or folder) was renamed or moved (`newPath`), or deleted (`newPath` null): conversations follow it. */
export const CHAT_NOTE_RELOCATED = "copilot:chat-note-relocated";
/** Stage one or more files + optional prompt text in the chat composer without auto-sending (expanding the drawer). */
export const CHAT_STAGE_ATTACHMENT = "copilot:chat-stage-attachment";
/** Auto-send a turn (text + attachments and/or files to upload) directly to the active chat thread (expanding the drawer). */
export const CHAT_SEND_TURN = "copilot:chat-send-turn";
/** Insert an illustration block into the currently open editable note. */
export const ILLUSTRATION_INSERT_NOTE = "copilot:illustration-insert-note";
/** Pin an illustration scene as a crisp vector floating element on the active editable whiteboard. */
export const ILLUSTRATION_PIN_WHITEBOARD = "copilot:illustration-pin-whiteboard";

export type StagedChatAttachment = { name: string; url: string; size?: number | null; content_type?: string | null };

export type ChatHistoryUpdatedDetail = { spaceId: number };
export type ChatOpenThreadDetail = { spaceId: number; threadId: string };
export type ChatStartLinkedDetail = { spaceId: number; notePath: string };
export type ChatSetThreadLinkDetail = { spaceId: number; threadId: string; notePath: string; action: "link" | "unlink" };
export type ChatNoteRelocatedDetail = { spaceId: number; oldPath: string; newPath: string | null };
export type ChatStageAttachmentDetail = { files: File[]; prompt?: string; newChat?: boolean };
export type ChatSendTurnDetail = { text: string; attachments?: StagedChatAttachment[]; files?: File[] };
export type IllustrationInsertNoteDetail = { scene: IllustrationScene; handled?: boolean };
export type IllustrationPinWhiteboardDetail = { scene: IllustrationScene; handled?: boolean };

type Broadcast =
  | { type: typeof CHAT_HISTORY_UPDATED; detail: ChatHistoryUpdatedDetail }
  | { type: typeof CHAT_NOTE_RELOCATED; detail: ChatNoteRelocatedDetail };

const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("copilot:chat") : null;

// What other windows broadcast, dispatched here as this window's own events.
channel?.addEventListener("message", (event: MessageEvent<Broadcast>) => {
  const data = event.data;
  if (data && (data.type === CHAT_HISTORY_UPDATED || data.type === CHAT_NOTE_RELOCATED)) {
    window.dispatchEvent(new CustomEvent(data.type, { detail: { ...data.detail, remote: true } }));
  }
});

function dispatch<T>(type: string, detail: T) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<T>(type, { detail }));
}

function broadcast(message: Broadcast) {
  dispatch(message.type, message.detail);
  try {
    channel?.postMessage(message);
  } catch {
    // BroadcastChannel error ignored
  }
}

/** A note path as conversations link it: relative to content/, forward slashes. */
export function normalizeLinkedPath(path: string): string {
  return path.trim().replace(/^[\\/]+/, "").replace(/\\/g, "/");
}

/** Whether `path` is `base` or inside it (a folder). */
export function isUnderPath(path: string, base: string): boolean {
  return path === base || path.startsWith(`${base.replace(/\/+$/, "")}/`);
}

/**
 * Linked note paths after `oldPath` moved to `newPath` (a note or folder; `null` when it was deleted): each one at or
 * under it follows it (or is dropped), without repeats.
 */
export function relocateLinkedPaths(paths: string[], oldPath: string, newPath: string | null): string[] {
  const from = normalizeLinkedPath(oldPath);
  const to = newPath === null ? null : normalizeLinkedPath(newPath);
  const out: string[] = [];
  for (const p of paths) {
    const next = isUnderPath(p, from) ? (to === null ? null : to + p.slice(from.length)) : p;
    if (next && !out.includes(next)) out.push(next);
  }
  return out;
}

export function notifyChatHistoryUpdated(spaceId: number) {
  broadcast({ type: CHAT_HISTORY_UPDATED, detail: { spaceId } });
}

export function openChatThread(spaceId: number, threadId: string) {
  dispatch<ChatOpenThreadDetail>(CHAT_OPEN_THREAD, { spaceId, threadId });
}

export function startLinkedChat(spaceId: number, notePath: string) {
  dispatch<ChatStartLinkedDetail>(CHAT_START_LINKED, { spaceId, notePath: normalizeLinkedPath(notePath) });
}

export function setChatThreadLink(spaceId: number, threadId: string, notePath: string, action: "link" | "unlink") {
  dispatch<ChatSetThreadLinkDetail>(CHAT_SET_THREAD_LINK, { spaceId, threadId, notePath: normalizeLinkedPath(notePath), action });
}

export function notifyChatNoteRelocated(spaceId: number, oldPath: string, newPath: string | null) {
  if (!oldPath || oldPath === newPath) return;
  broadcast({ type: CHAT_NOTE_RELOCATED, detail: { spaceId, oldPath, newPath } });
}

export function stageChatAttachment(files: File[], prompt?: string, options?: { newChat?: boolean }) {
  dispatch<ChatStageAttachmentDetail>(CHAT_STAGE_ATTACHMENT, {
    files,
    prompt,
    ...(options?.newChat ? { newChat: true } : {}),
  });
}

export function sendChatTurn(detail: ChatSendTurnDetail) {
  dispatch<ChatSendTurnDetail>(CHAT_SEND_TURN, detail);
}

/** Dispatches `ILLUSTRATION_INSERT_NOTE`; returns true if an open editable note handled it. */
export function insertIllustrationIntoNote(scene: IllustrationScene): boolean {
  const detail: IllustrationInsertNoteDetail = { scene, handled: false };
  dispatch(ILLUSTRATION_INSERT_NOTE, detail);
  return Boolean(detail.handled);
}

/** Dispatches `ILLUSTRATION_PIN_WHITEBOARD`; returns true if an open editable whiteboard handled it. */
export function pinIllustrationToWhiteboard(scene: IllustrationScene): boolean {
  const detail: IllustrationPinWhiteboardDetail = { scene, handled: false };
  dispatch(ILLUSTRATION_PIN_WHITEBOARD, detail);
  return Boolean(detail.handled);
}

/** Calls `handler` with each `type` event's detail (the latest handler, without resubscribing). */
export function useChatEvent<T>(type: string, handler: (detail: T & { remote?: boolean }) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<T & { remote?: boolean }>).detail;
      if (detail) latest.current(detail);
    };
    window.addEventListener(type, listener);
    return () => window.removeEventListener(type, listener);
  }, [type]);
}
