import { format } from "d3-format";

import type { IllustrationUnits } from "../schema/scene";
import type { HoverTarget } from "../svg/IllustrationStage";

const numFmt = format(".4~g");

/**
 * Clamped HTML hover popover showing engineering geometry metadata and world coordinates.
 * Styled with tabular `IBM Plex Mono` numerals and `pointer-events: none` so it never blocks pan/zoom.
 */
export function HoverTooltip({
  target,
  units,
  stageWidth,
  stageHeight,
}: {
  target: HoverTarget | null;
  units: IllustrationUnits;
  stageWidth: number;
  stageHeight: number;
}) {
  if (!target) return null;

  const tipW = 210;
  const tipH = 92;
  const pad = 10;
  const [sx, sy] = target.screen;
  const left = Math.min(Math.max(pad, sx + 14), Math.max(pad, stageWidth - tipW - pad));
  const top = sy - tipH - 12 >= pad ? sy - tipH - 12 : Math.min(stageHeight - tipH - pad, sy + 14);
  const u = units ? ` ${units}` : "";

  return (
    <div
      role="status"
      className="pointer-events-none absolute z-20 max-w-[220px] rounded-lg border border-border-strong bg-surface-raised/95 px-2.5 py-2 text-xs shadow-xl backdrop-blur-sm"
      style={{ left, top }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-semibold text-text-primary">{target.title}</span>
        {target.subtitle && target.subtitle !== target.title && (
          <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-accent-soft">{target.subtitle}</span>
        )}
      </div>
      <div className="eng-mono mt-0.5 text-[11px] text-text-muted">
        ({numFmt(target.world[0])}, {numFmt(target.world[1])})
        {u}
      </div>
      {target.meta && Object.keys(target.meta).length > 0 && (
        <dl className="eng-mono mt-1.5 grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 border-t border-border-default pt-1.5 text-[11px]">
          {Object.entries(target.meta).map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-text-muted">{k}</dt>
              <dd className="text-right font-medium text-text-primary">{typeof v === "number" ? numFmt(v) : v}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
