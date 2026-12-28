import { useSyncExternalStore } from "react";

import { apiUrl } from "./platform";

export type ConnectionState = "connected" | "reconnecting" | "offline";

const POLL_MS = 15_000;
const RETRY_MS = 4_000;
const DEBOUNCE_MS = 2_000;
/** Consecutive failed checks before "reconnecting" becomes "offline". */
const OFFLINE_AFTER = 3;

let state: ConnectionState = "connected";
let pending: ConnectionState | null = null;
let debounce: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let started = false;
const listeners = new Set<() => void>();

function commit(next: ConnectionState) {
  if (next === state) return;
  state = next;
  listeners.forEach((fn) => fn());
}

/** Moves to `next` unless it's a flicker: changes settle for ~2s first (but recovering to `connected` is immediate). */
function settle(next: ConnectionState) {
  if (next === state) {
    pending = null;
    clearTimeout(debounce);
    return;
  }
  if (next === "connected") {
    pending = null;
    clearTimeout(debounce);
    commit(next);
    return;
  }
  if (pending === next) return;
  pending = next;
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    pending = null;
    commit(next);
  }, DEBOUNCE_MS);
}

function evaluate() {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return settle("offline");
  if (failures === 0) return settle("connected");
  settle(failures >= OFFLINE_AFTER ? "offline" : "reconnecting");
}

/** Called by the API layer on every request, so a failing fetch is noticed before the next poll. */
export function reportFetch(ok: boolean) {
  if (ok) failures = 0;
  else failures++;
  evaluate();
  if (!ok) schedule(RETRY_MS);
}

async function check() {
  try {
    const res = await fetch(apiUrl("/health"), { cache: "no-store" });
    reportFetch(res.ok);
  } catch {
    reportFetch(false);
  }
}

function schedule(ms: number) {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    await check();
    schedule(failures > 0 ? RETRY_MS : POLL_MS);
  }, ms);
}

function start() {
  if (started) return;
  started = true;
  window.addEventListener("online", () => void check());
  window.addEventListener("offline", () => evaluate());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void check();
  });
  void check();
  schedule(POLL_MS);
}

function subscribe(fn: () => void) {
  start();
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useConnection(): ConnectionState {
  return useSyncExternalStore(subscribe, () => state);
}
