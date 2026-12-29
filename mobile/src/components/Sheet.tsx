import { useEffect, useRef, useState, type ReactNode } from "react";

import { dismissTopLayer, useLayerHistory, useVisualViewportHeight } from "../lib/platform";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * A bottom sheet: scrim tap, swipe-down on its header and Android Back all close it (`onClose`). It is a dialog (modal,
 * focus trapped, focus returned), capped to the visible viewport so the keyboard never hides it, and padded by the bottom
 * safe-area inset. `footer` stays pinned under the scrolling body (a sticky CTA).
 */
export default function Sheet({
  label,
  onClose,
  header,
  children,
  footer,
  full = false,
  tall = false,
}: {
  label: string;
  onClose: () => void;
  header?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Takes the whole visible height (pickers). */
  full?: boolean;
  /** About 92% of the visible height (the task sheet), leaving the scrim visible above it. */
  tall?: boolean;
}) {
  useLayerHistory(true, onClose);
  const vvh = useVisualViewportHeight();
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(0);
  const start = useRef<number | null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const el = ref.current;
    if (el && !el.contains(document.activeElement)) {
      (el.querySelector<HTMLElement>("[data-autofocus]") ?? el.querySelector<HTMLElement>(FOCUSABLE) ?? el).focus({ preventScroll: true });
    }
    return () => previous?.focus?.({ preventScroll: true });
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      dismissTopLayer();
      return;
    }
    if (e.key !== "Tab" || !ref.current) return;
    const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const maxHeight = Math.max(240, vvh - 8);
  const tallHeight = Math.min(maxHeight, Math.round(vvh * 0.92));
  return (
    <div className="fixed inset-x-0 top-0 z-50 flex flex-col justify-end" style={{ height: vvh }} onKeyDown={onKeyDown}>
      <div className="absolute inset-0 animate-fade-in bg-black/60" onClick={() => dismissTopLayer()} data-testid="scrim" aria-hidden="true" />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className="chrome relative flex animate-sheet-in flex-col rounded-t-2xl border border-b-0 border-border-light bg-surface-raised shadow-2xl"
        style={{ maxHeight, height: tall ? tallHeight : full ? maxHeight : undefined, transform: drag ? `translateY(${drag}px)` : undefined, transition: drag ? "none" : undefined }}
      >
        <div
          className="flex-none touch-none"
          onPointerDown={(e) => {
            start.current = e.clientY;
            (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (start.current !== null) setDrag(Math.max(0, e.clientY - start.current));
          }}
          onPointerUp={() => {
            const far = drag > 90;
            start.current = null;
            setDrag(0);
            if (far) dismissTopLayer();
          }}
          onPointerCancel={() => {
            start.current = null;
            setDrag(0);
          }}
        >
          <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-border-strong" aria-hidden="true" />
          {header}
        </div>
        <div className="scroll-y min-h-0 flex-1">{children}</div>
        {footer && <div className="flex-none border-t border-border bg-surface-raised px-4 pt-3">{footer}</div>}
        <div className="flex-none" style={{ height: "max(var(--sab), 12px)" }} />
      </div>
    </div>
  );
}

/** A sheet's title block: name, a mono kind label and an optional path. */
export function SheetHeader({ title, kind, path }: { title: string; kind?: string; path?: string }) {
  return (
    <div className="px-4 pb-3 pt-3">
      <div className="flex items-baseline gap-2">
        <h2 className="min-w-0 flex-1 truncate text-[16px] font-semibold leading-6 text-text-primary">{title}</h2>
        {kind && <span className="flex-none font-mono text-xs uppercase tracking-wider text-text-muted">{kind}</span>}
      </div>
      {path && <div className="truncate font-mono text-xs text-text-muted">{path}</div>}
    </div>
  );
}

/** One 52px action row in an action sheet. */
export function SheetRow({
  icon,
  label,
  onClick,
  danger = false,
  accent = false,
  disabled = false,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
  accent?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex h-[52px] w-full items-center gap-3 px-4 text-left text-[16px] active:bg-surface-active disabled:opacity-40 ${
        danger ? "text-danger" : "text-text-primary"
      }`}
    >
      <span className={`flex-none ${danger ? "text-danger" : accent ? "text-accent" : "text-text-muted"}`}>{icon}</span>
      {label}
    </button>
  );
}
