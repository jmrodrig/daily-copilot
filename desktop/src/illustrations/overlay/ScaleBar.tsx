import { format } from "d3-format";

import type { IllustrationUnits } from "../schema/scene";

const NICE_STEPS = [1, 2, 5];
const fmt = format(".4~g");

/**
 * Pick a clean engineering scale bar length (1 / 2 / 5 × 10^n) that maps to ~60–130 px on screen.
 */
function pickScaleStep(pxPerUnit: number): { worldLength: number; pixelWidth: number } | null {
  if (!Number.isFinite(pxPerUnit) || pxPerUnit <= 0) return null;
  const targetPx = 88;
  const rawWorld = targetPx / pxPerUnit;
  const exp = Math.floor(Math.log10(rawWorld));
  const pow = 10 ** exp;

  let best = NICE_STEPS[0] * pow;
  let bestDiff = Infinity;
  for (const mul of [0.1, 1, 10]) {
    for (const s of NICE_STEPS) {
      const candidate = s * pow * mul;
      const px = candidate * pxPerUnit;
      if (px >= 42 && px <= 150) {
        const diff = Math.abs(px - targetPx);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = candidate;
        }
      }
    }
  }
  const pixelWidth = best * pxPerUnit;
  if (pixelWidth < 24 || pixelWidth > 220) return null;
  return { worldLength: best, pixelWidth };
}

export function ScaleBar({ pxPerUnit, units }: { pxPerUnit: number; units: IllustrationUnits }) {
  const step = pickScaleStep(pxPerUnit);
  if (!step) return null;

  const label = units ? `${fmt(step.worldLength)} ${units}` : fmt(step.worldLength);

  return (
    <div
      className="eng-mono flex flex-col items-start gap-0.5 rounded bg-background/80 px-2 py-1 text-[11px] leading-none text-text-secondary backdrop-blur-sm border border-border-default/70"
      aria-label={`Scale bar: ${label}`}
    >
      <span className="font-medium text-text-primary">{label}</span>
      <div className="flex items-end" style={{ width: Math.round(step.pixelWidth) }}>
        <span className="h-1.5 w-1/2 border-y border-l border-text-primary bg-text-primary/80" />
        <span className="h-1.5 w-1/2 border border-text-primary bg-transparent" />
      </div>
    </div>
  );
}
