import { useEffect, useRef, useState } from "react";

/**
 * Everything that differs between the browser PWA and the Capacitor WebView lives here (Milestone 4 wraps this same app):
 * where the API is, the viewport, and the back stack.
 */

export const isCapacitor = typeof window !== "undefined" && !!(window as unknown as { Capacitor?: unknown }).Capacitor;

/** The PWA is served from the backend's own origin, so its API base is empty; a native WebView needs the tailnet URL. */
const NATIVE_DEFAULT = "https://designer.tailf76a98.ts.net";
export const apiBaseUrl: string =
  (typeof localStorage !== "undefined" && localStorage.getItem("copilot.mobile.apiBase")) || (isCapacitor ? NATIVE_DEFAULT : "");

/** An API path (or an `/api/...` asset URL a note holds) as a fetchable URL. */
export function apiUrl(path: string): string {
  if (/^(https?:|data:|blob:)/i.test(path)) return path;
  return `${apiBaseUrl}${path}`;
}

/**
 * The visible viewport's height: `100dvh` already tracks it where `interactive-widget=resizes-content` is honoured; this
 * is the fallback for iOS and Capacitor, where the keyboard overlays the page instead.
 */
export function useVisualViewportHeight(): number {
  const [height, setHeight] = useState(() => window.visualViewport?.height ?? window.innerHeight);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setHeight(Math.round(vv.height));
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return height;
}

// ---- Back stack -------------------------------------------------------------------------------------------------------
// Every sheet, viewer and lightbox is a layer with its own history entry, so Android's Back closes the top one rather than
// leaving the app. History changes are serialised: `history.back()` is asynchronous, and a push made before it lands would
// be popped by it.

type Layer = { id: number; close: () => void };
const layers: Layer[] = [];
type Op = { type: "push"; id: number } | { type: "back" };
const queue: Op[] = [];
let running = false;
let skipPops = 0;
let nextId = 1;

function run() {
  if (running) return;
  const op = queue.shift();
  if (!op) return;
  if (op.type === "push") {
    history.pushState({ layer: op.id }, "");
    run();
    return;
  }
  running = true;
  skipPops++;
  let done = false;
  const finish = (answered: boolean) => {
    if (done) return;
    done = true;
    clearTimeout(timeout);
    window.removeEventListener("popstate", onPop);
    // If the browser never answered (nothing to go back to), the skip it was owed must not eat a real Back later.
    if (!answered) skipPops = Math.max(0, skipPops - 1);
    running = false;
    run();
  };
  const onPop = () => finish(true);
  const timeout = setTimeout(() => finish(false), 400);
  window.addEventListener("popstate", onPop);
  history.back();
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    if (skipPops > 0) {
      skipPops--;
      return;
    }
    // The user went back: close the top layer.
    layers.pop()?.close();
  });
}

function pushLayer(close: () => void): () => void {
  const layer: Layer = { id: nextId++, close };
  layers.push(layer);
  queue.push({ type: "push", id: layer.id });
  run();
  return () => {
    const at = layers.indexOf(layer);
    if (at < 0) return; // already closed by Back
    layers.splice(at, 1);
    queue.push({ type: "back" });
    run();
  };
}

/** Closes the top layer the way Back would (used by close buttons so the history entry goes with it). */
export function dismissTopLayer() {
  history.back();
}

/**
 * While `open`, holds a history entry so Android Back calls `onClose` instead of leaving the screen. Close it from the UI
 * with `dismissTopLayer()` (or by changing `open`, which drops the entry quietly).
 */
export function useLayerHistory(open: boolean, onClose: () => void) {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    if (!open) return;
    return pushLayer(() => ref.current());
  }, [open]);
}
