import simplify from "simplify-js";

import type { Point2D } from "../schema/scene";

const DECIMATION_THRESHOLD = 200;

/**
 * Decimate dense world-space point arrays (>200 points) using Ramer-Douglas-Peucker (`simplify-js`)
 * with tolerance `0.5 / pxPerUnit` (half a screen pixel in world units), preserving endpoints.
 */
export function simplifyWorldPoints(points: Point2D[], pxPerUnit: number, closed = false): Point2D[] {
  if (points.length <= DECIMATION_THRESHOLD) return points;
  const tolerance = 0.5 / Math.max(pxPerUnit, 1e-6);
  const input = points.map(([x, y]) => ({ x, y }));
  const simplified = simplify(input, tolerance, true);
  if (simplified.length < (closed ? 3 : 2)) return points;
  return simplified.map((p) => [p.x, p.y] as Point2D);
}
