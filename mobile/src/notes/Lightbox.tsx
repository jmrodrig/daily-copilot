import { useRef, useState } from "react";

import { Close } from "../components/icons";
import { dismissTopLayer, useLayerHistory } from "../lib/platform";

type View = { scale: number; x: number; y: number };
const MIN = 1;
const MAX = 5;

/**
 * A full-screen image: pinch to zoom, double-tap for 2×, drag to pan, swipe down (when not zoomed) or Back to close. It sits
 * over everything on #000 at ~96%, with a 44px close button inside the safe area and a mono caption.
 */
export default function Lightbox({ src, alt, onClose }: { src: string; alt?: string | null; onClose: () => void }) {
  useLayerHistory(true, onClose);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const [dragY, setDragY] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ dist: number; scale: number; x: number; y: number; cx: number; cy: number } | null>(null);
  const lastTap = useRef(0);
  const [failed, setFailed] = useState(false);
  const [nonce, setNonce] = useState(0);

  const clamp = (v: View): View => {
    const scale = Math.min(MAX, Math.max(MIN, v.scale));
    if (scale === 1) return { scale, x: 0, y: 0 };
    const limit = ((scale - 1) * Math.min(window.innerWidth, window.innerHeight)) / 1.2;
    return { scale, x: Math.max(-limit, Math.min(limit, v.x)), y: Math.max(-limit, Math.min(limit, v.y)) };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale: view.scale, x: view.x, y: view.y, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    } else {
      gesture.current = { dist: 0, scale: view.scale, x: view.x, y: view.y, cx: e.clientX, cy: e.clientY };
      const now = Date.now();
      if (now - lastTap.current < 280) {
        setView((v) => clamp(v.scale > 1 ? { scale: 1, x: 0, y: 0 } : { scale: 2, x: 0, y: 0 }));
        lastTap.current = 0;
      } else lastTap.current = now;
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    if (pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (g.dist) setView(clamp({ scale: g.scale * (dist / g.dist), x: g.x + ((a.x + b.x) / 2 - g.cx), y: g.y + ((a.y + b.y) / 2 - g.cy) }));
      return;
    }
    const dx = e.clientX - g.cx;
    const dy = e.clientY - g.cy;
    if (view.scale > 1) setView(clamp({ scale: view.scale, x: g.x + dx, y: g.y + dy }));
    else setDragY(Math.max(0, dy));
  };

  const end = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) {
      gesture.current = null;
      if (dragY > 110) dismissTopLayer();
      setDragY(0);
    } else if (pointers.current.size === 1) {
      const [p] = [...pointers.current.values()];
      gesture.current = { dist: 0, scale: view.scale, x: view.x, y: view.y, cx: p.x, cy: p.y };
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt ? `Image: ${alt}` : "Image"}
      className="fixed inset-0 z-[60] flex flex-col"
      style={{ background: `rgba(0,0,0,${Math.max(0.3, 0.96 - dragY / 500)})` }}
      onKeyDown={(e) => e.key === "Escape" && dismissTopLayer()}
    >
      <button
        type="button"
        aria-label="Close image"
        onClick={() => dismissTopLayer()}
        className="absolute right-3 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-black/60 text-text-primary"
        style={{ top: "calc(var(--sat) + 8px)" }}
        autoFocus
      >
        <Close size={22} />
      </button>
      <div
        className="flex min-h-0 flex-1 items-center justify-center overflow-hidden"
        style={{ touchAction: "none" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        data-testid="lightbox-surface"
      >
        {failed ? (
          <div className="rounded-xl border border-border-light bg-surface-raised p-4 text-center">
            <p className="text-text-primary">The image didn't load</p>
            <button
              type="button"
              className="mt-3 h-11 rounded-xl border border-border-light px-4 text-sm"
              onClick={() => {
                setFailed(false);
                setNonce((n) => n + 1);
              }}
            >
              Try again
            </button>
          </div>
        ) : (
          <img
            key={nonce}
            src={src}
            alt={alt ?? ""}
            draggable={false}
            onError={() => setFailed(true)}
            data-testid="lightbox-image"
            data-scale={view.scale}
            className="max-h-full max-w-full select-none object-contain"
            style={{ transform: `translate(${view.x}px, ${view.y + dragY}px) scale(${view.scale})`, transition: gesture.current ? "none" : "transform 160ms ease-out", borderRadius: 0 }}
          />
        )}
      </div>
      {alt && (
        <p className="flex-none truncate px-4 pt-2 text-center font-mono text-xs text-text-secondary" style={{ paddingBottom: "max(var(--sab), 16px)" }}>
          {alt}
        </p>
      )}
      {!alt && <div style={{ height: "max(var(--sab), 16px)" }} />}
    </div>
  );
}
