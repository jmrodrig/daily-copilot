import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import type { FolderNode, ProjectOption } from "../lib/types";

/** The fallback project colours (shared/design-tokens.json), by order of appearance. */
const PROJECT_FALLBACKS = ["#6CB6EA", "#B7A3F2", "#56C8A8", "#F59E4B", "#F28BC0"];

/** The colour of a project folder: the project's own, else a stable pick from the token palette. */
export function projectColor(code: string, projects: ProjectOption[]): string {
  const match = projects.find((p) => p.code === code || p.folder_path === code);
  if (match?.color) return match.color;
  let hash = 0;
  for (const ch of code) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PROJECT_FALLBACKS[hash % PROJECT_FALLBACKS.length];
}

/** Tint of a colour for a pill's fill. */
export const tint = (hex: string, alpha = 0.16) => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "transparent";
  const n = parseInt(m[1], 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
};

/** A small mono pill: a project code, `draft`, `published`, a tag. */
export function Pill({ children, color, tone = "default" }: { children: ReactNode; color?: string; tone?: "default" | "accent" | "muted" }) {
  const c = color ?? (tone === "accent" ? "#F2B544" : tone === "muted" ? "#97A5AE" : "#C5D0D6");
  return (
    <span
      className="inline-flex h-[22px] flex-none items-center rounded-full border px-2 font-mono text-xs"
      style={{ color: c, borderColor: color || tone === "accent" ? c : "#2F3E48", background: color ? tint(color) : tone === "accent" ? tint("#F2B544", 0.1) : undefined }}
    >
      {children}
    </span>
  );
}

export const ProjectDot = ({ color }: { color: string }) => <span className="block h-2 w-2 flex-none rounded-full" style={{ background: color }} />;

/** A note's project: the top-level folder of its path when that folder is a project. */
export function projectOf(path: string, root: FolderNode | null): string | null {
  const top = path.split("/")[0];
  if (!top || !path.includes("/")) return null;
  return root?.folders.find((f) => f.name === top && f.is_project) ? top : null;
}

export function Spinner({ size = 16 }: { size?: number }) {
  return (
    <span
      className="inline-block animate-spin rounded-full border-2 border-current border-t-transparent"
      style={{ width: size, height: size }}
      role="status"
      aria-label="Working"
    />
  );
}

/** Compact single-line input (density.mobile.input: <= 40px tall, >= 16px font so iOS never zooms). */
export const INPUT_CLASS =
  "h-9 rounded-lg border border-border-light bg-surface-panel px-2.5 text-[16px] leading-5 text-text-primary placeholder:text-text-muted/70";

/** A primary (brass) or secondary compact button (xs 32px / sm 36px / md 40px). */
export function Button({
  children,
  onClick,
  disabled,
  busy,
  tone = "primary",
  type = "button",
  size = "md",
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
  tone?: "primary" | "secondary" | "danger";
  type?: "button" | "submit";
  size?: "xs" | "sm" | "md";
  className?: string;
}) {
  const tones = {
    primary: "bg-accent text-text-onAccent disabled:bg-surface-active disabled:text-text-muted",
    secondary: "border border-border-light bg-surface-raised text-text-primary disabled:text-text-muted",
    danger: "bg-danger text-text-onAccent disabled:bg-surface-active disabled:text-text-muted",
  };
  const sizes = {
    md: "h-10 rounded-xl px-3.5 text-sm font-semibold",
    sm: "h-9 rounded-lg px-3 text-sm font-semibold",
    xs: "h-8 rounded-lg px-2.5 text-xs font-semibold",
  };
  return (
    <button
      type={type}
      data-ui-button=""
      disabled={disabled || busy}
      onClick={onClick}
      className={`flex items-center justify-center gap-2 ${sizes[size]} ${tones[tone]} ${className}`}
    >
      {busy && <Spinner />}
      {children}
    </button>
  );
}

// ---- Toasts -----------------------------------------------------------------------------------------------------------
export type ToastAction = { label: string; onClick: () => void };
type ToastFn = (text: string, tone?: "ok" | "error", action?: ToastAction) => void;
const ToastContext = createContext<ToastFn>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "error"; id: number; action?: ToastAction } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const show = useCallback<ToastFn>((text, tone = "ok", action) => {
    clearTimeout(timer.current);
    setToast({ text, tone, id: Date.now(), action });
    // A toast with an action (Undo, View) stays long enough to be tapped.
    timer.current = setTimeout(() => setToast(null), action ? 6000 : 3500);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite" role="status" className="pointer-events-none fixed inset-x-0 z-[70] flex justify-center px-4" style={{ bottom: "calc(var(--sab) + 124px)" }}>
        {toast && (
          <div
            key={toast.id}
            data-testid="toast"
            className={`animate-sheet-in flex items-center gap-1 rounded-xl border pl-4 text-sm shadow-xl ${toast.action ? "pointer-events-auto pr-1" : "pr-4"} ${
              toast.tone === "error" ? "border-danger/60 bg-surface-raised text-danger" : "border-border-light bg-surface-active text-text-primary"
            }`}
          >
            <span className="py-2.5">{toast.text}</span>
            {toast.action && (
              <button
                type="button"
                onClick={() => {
                  const run = toast.action!.onClick;
                  setToast(null);
                  run();
                }}
                className="h-11 flex-none rounded-lg px-3 font-semibold text-accent"
              >
                {toast.action.label}
              </button>
            )}
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

/** Pointer handlers for a 500ms long-press (and a swallowed click after it fires). */
export function useLongPress(onLong: () => void, ms = 500) {
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const origin = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const cancel = () => {
    clearTimeout(timer.current);
    origin.current = null;
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      fired.current = false;
      origin.current = { x: e.clientX, y: e.clientY };
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        fired.current = true;
        navigator.vibrate?.(10);
        onLong();
      }, ms);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (origin.current && Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > 8) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onContextMenu: (e: React.SyntheticEvent) => {
      e.preventDefault();
      if (!fired.current) {
        fired.current = true;
        onLong();
      }
    },
    /** Wrap a click handler so the tap that ends a long-press doesn't also fire it. */
    guard: (fn: () => void) => () => {
      if (fired.current) {
        fired.current = false;
        return;
      }
      fn();
    },
  };
}

/** Relative time, in mono-friendly short form. */
export function relativeTime(iso: string, now = Date.now()): string {
  const t = new Date(iso.endsWith("Z") || /[+-]\d\d:\d\d$/.test(iso) ? iso : iso).getTime();
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
