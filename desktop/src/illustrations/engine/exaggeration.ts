import type { IllustrationScene, PathShape, Point2D } from "../schema/scene";

export type ExaggerationMode = "1x" | "auto" | "2x" | "5x" | "10x";

export const EXAGGERATION_MODES: { mode: ExaggerationMode; label: string }[] = [
  { mode: "1x", label: "1×" },
  { mode: "auto", label: "Auto" },
  { mode: "2x", label: "2×" },
  { mode: "5x", label: "5×" },
  { mode: "10x", label: "10×" },
];

/** Whether a scene defines exaggeration settings or any deformed shape points. */
export function hasExaggeration(scene: IllustrationScene): boolean {
  if (scene.exaggeration) return true;
  return scene.shapes.some((s) => (s.kind === "polygon" || s.kind === "polyline" || s.kind === "spline") && !!s.exaggeratedPoints?.length);
}

/**
 * Compute an automatic exaggeration factor when the scene omits `exaggeration.defaultFactor`:
 * aims for peak deformation of ~8% of the overall undeformed span.
 */
function inferAutoFactor(scene: IllustrationScene): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxDelta = 0;

  for (const s of scene.shapes) {
    if (s.kind === "polygon" || s.kind === "polyline" || s.kind === "spline") {
      for (const [x, y] of s.points) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (s.exaggeratedPoints && s.exaggeratedPoints.length === s.points.length) {
        for (let i = 0; i < s.points.length; i++) {
          const d = Math.hypot(s.exaggeratedPoints[i][0] - s.points[i][0], s.exaggeratedPoints[i][1] - s.points[i][1]);
          if (d > maxDelta) maxDelta = d;
        }
      }
    }
  }
  const span = Math.max(maxX - minX, maxY - minY, 1);
  if (maxDelta <= 1e-9) return 1;
  const raw = (span * 0.08) / maxDelta;
  return Math.max(1, Math.min(500, Math.round(raw)));
}

/** Resolve numeric exaggeration multiplier for the chosen mode. */
export function resolveExaggerationFactor(scene: IllustrationScene, mode: ExaggerationMode): number {
  if (mode === "1x") return 1;
  if (mode === "auto") return scene.exaggeration?.defaultFactor ?? inferAutoFactor(scene);
  if (mode === "2x") return 2;
  if (mode === "5x") return 5;
  return 10;
}

/**
 * Delta-only exaggeration:
 * - When `exaggeratedPoints` is provided, each vertex moves from `p` along `(ex - p) * factor`.
 * - When `pivot` is provided without `exaggeratedPoints`, points remain unchanged unless explicitly displaced,
 *   while pivot anchoring ensures displacements at the pivot stay pinned if delta shifts occur.
 */
export function applyPathExaggeration(
  shape: PathShape,
  factor: number,
  pivot?: Point2D,
): { points: Point2D[]; isDeformed: boolean } {
  if (!shape.exaggeratedPoints || shape.exaggeratedPoints.length !== shape.points.length) {
    return { points: shape.points, isDeformed: false };
  }

  // If pivot matches a vertex or lies in the scene, anchor its delta when computing relative magnification.
  let pivotDx = 0;
  let pivotDy = 0;
  if (pivot) {
    let bestDist = Infinity;
    for (let i = 0; i < shape.points.length; i++) {
      const dist = Math.hypot(shape.points[i][0] - pivot[0], shape.points[i][1] - pivot[1]);
      if (dist < bestDist) {
        bestDist = dist;
        if (dist < 1e-6) {
          pivotDx = shape.exaggeratedPoints[i][0] - shape.points[i][0];
          pivotDy = shape.exaggeratedPoints[i][1] - shape.points[i][1];
        }
      }
    }
  }

  const out: Point2D[] = shape.points.map(([x, y], i) => {
    const [ex, ey] = shape.exaggeratedPoints![i];
    const dx = ex - x - pivotDx;
    const dy = ey - y - pivotDy;
    return [x + pivotDx + dx * factor, y + pivotDy + dy * factor];
  });

  const hasDelta = shape.points.some(
    ([x, y], i) => Math.abs(shape.exaggeratedPoints![i][0] - x) > 1e-9 || Math.abs(shape.exaggeratedPoints![i][1] - y) > 1e-9,
  );
  return { points: out, isDeformed: hasDelta };
}
