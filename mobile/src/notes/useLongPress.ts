import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

export const LONG_PRESS_MS = 450;
const MOVE_PX = 10;

/**
 * A 450ms hold that fires `onLongPress` (with a small buzz), cancelled by moving more than 10px, lifting or cancelling.
 * `swallowClick` eats the click that follows a hold so it does not also act as a tap.
 */
export function useLongPress(onLongPress: (() => void) | undefined) {
  const [pressing, setPressing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const latest = useRef(onLongPress);
  latest.current = onLongPress;

  const cancel = () => {
    clearTimeout(timer.current);
    start.current = null;
    setPressing(false);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  if (!onLongPress) return { pressing: false, handlers: {}, swallowClick: () => false };
  return {
    pressing,
    handlers: {
      onPointerDown: (e: PointerEvent) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        fired.current = false;
        start.current = { x: e.clientX, y: e.clientY };
        setPressing(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          fired.current = true;
          start.current = null;
          setPressing(false);
          navigator.vibrate?.(15);
          latest.current?.();
        }, LONG_PRESS_MS);
      },
      onPointerMove: (e: PointerEvent) => {
        const s = start.current;
        if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > MOVE_PX) cancel();
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
      onContextMenu: (e: MouseEvent) => e.preventDefault(),
    },
    /** True (once) for the click that trails a long-press. */
    swallowClick: () => {
      const was = fired.current;
      fired.current = false;
      return was;
    },
  };
}
