import { area, curveCatmullRom, curveLinear, curveLinearClosed, line } from "d3-shape";

import type { ArcShape, CircleShape, IllustrationVector, PathShape, Point2D, RectShape } from "../schema/scene";
import type { Projector } from "./projector";
import { simplifyWorldPoints } from "./simplify";

const DEG_TO_RAD = Math.PI / 180;

/** Build an SVG `d` path for polygon, polyline, or Catmull-Rom spline in screen coordinates. */
export function buildPathShapeD(shape: PathShape, worldPoints: Point2D[], projector: Projector): string {
  const closed = shape.kind === "polygon";
  const decimated = simplifyWorldPoints(worldPoints, projector.pxPerUnit, closed);
  const screenPoints = decimated.map((pt) => projector.toScreen(pt));

  const gen = line<Point2D>()
    .x((d) => d[0])
    .y((d) => d[1]);

  if (shape.kind === "polygon") {
    gen.curve(curveLinearClosed);
  } else if (shape.kind === "spline") {
    gen.curve(curveCatmullRom.alpha(0.5));
  } else {
    gen.curve(curveLinear);
  }

  return gen(screenPoints) ?? "";
}

/** Screen-space geometry for a world-space rect (`x`, `y` is lower-left in right-handed Cartesian coords). */
export function buildRectGeometry(
  shape: RectShape,
  projector: Projector,
): { x: number; y: number; width: number; height: number; rx?: number; ry?: number } {
  const rect = projector.worldRectToScreen(shape.x, shape.y, shape.width, shape.height);
  if (shape.rx === undefined || shape.rx <= 0) return rect;
  const rx = Math.min(shape.rx * projector.pxPerUnitX, rect.width / 2);
  const ry = Math.min(shape.rx * projector.pxPerUnitY, rect.height / 2);
  return { ...rect, rx, ry };
}

/** Screen-space geometry for a world-space circle (becomes an ellipse if aspect is "free"). */
export function buildCircleGeometry(
  shape: CircleShape,
  projector: Projector,
): { cx: number; cy: number; rx: number; ry: number; isCircle: boolean } {
  const [cx, cy] = projector.toScreen([shape.cx, shape.cy]);
  const rx = shape.r * projector.pxPerUnitX;
  const ry = shape.r * projector.pxPerUnitY;
  return { cx, cy, rx, ry, isCircle: Math.abs(rx - ry) < 0.25 };
}

/**
 * Build SVG path `d` for a world-space arc with angles in degrees CCW from +X (+Y up).
 * Because SVG screen Y runs downward, CCW in world space maps to SVG sweep-flag 0 (and CW to 1).
 */
export function buildArcPathD(shape: ArcShape, projector: Projector): string {
  const rx = shape.r * projector.pxPerUnitX;
  const ry = shape.r * projector.pxPerUnitY;
  const deltaDeg = shape.endAngle - shape.startAngle;

  const ptAt = (deg: number): Point2D =>
    projector.toScreen([shape.cx + shape.r * Math.cos(deg * DEG_TO_RAD), shape.cy + shape.r * Math.sin(deg * DEG_TO_RAD)]);

  if (Math.abs(deltaDeg) < 1e-6) return "";

  // Full circle: split into two 180-degree arcs.
  if (Math.abs(deltaDeg) >= 359.999) {
    const p0 = ptAt(shape.startAngle);
    const pMid = ptAt(shape.startAngle + 180);
    const sweep = deltaDeg >= 0 ? 0 : 1;
    return `M ${p0[0]} ${p0[1]} A ${rx} ${ry} 0 1 ${sweep} ${pMid[0]} ${pMid[1]} A ${rx} ${ry} 0 1 ${sweep} ${p0[0]} ${p0[1]}`;
  }

  const pStart = ptAt(shape.startAngle);
  const pEnd = ptAt(shape.endAngle);
  const largeArc = Math.abs(deltaDeg) > 180 ? 1 : 0;
  const sweep = deltaDeg > 0 ? 0 : 1;
  return `M ${pStart[0]} ${pStart[1]} A ${rx} ${ry} 0 ${largeArc} ${sweep} ${pEnd[0]} ${pEnd[1]}`;
}

export interface DistributedCombGeometry {
  envelopePath: string;
  topRailPath: string;
  arrows: { from: Point2D; to: Point2D }[];
  labelAnchor: Point2D;
}

/** Build a distributed load comb (arrows + top rail + shaded load envelope via `d3-shape` `area`/`line`). */
export function buildDistributedLoadComb(vector: IllustrationVector, projector: Projector): DistributedCombGeometry | null {
  if (!vector.distributed || !vector.delta) return null;
  const { toOrigin, toDelta, count: rawCount } = vector.distributed;
  const count = Math.max(2, Math.min(24, rawCount ?? 6));
  const d0 = vector.delta;
  const d1 = toDelta ?? d0;

  const samples: { tail: Point2D; head: Point2D }[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const ox = vector.origin[0] + (toOrigin[0] - vector.origin[0]) * t;
    const oy = vector.origin[1] + (toOrigin[1] - vector.origin[1]) * t;
    const dx = d0[0] + (d1[0] - d0[0]) * t;
    const dy = d0[1] + (d1[1] - d0[1]) * t;
    samples.push({
      tail: projector.toScreen([ox, oy]),
      head: projector.toScreen([ox + dx, oy + dy]),
    });
  }

  const envelopeGen = area<{ tail: Point2D; head: Point2D }>()
    .x0((d) => d.tail[0])
    .y0((d) => d.tail[1])
    .x1((d) => d.head[0])
    .y1((d) => d.head[1]);

  const railGen = line<{ tail: Point2D; head: Point2D }>()
    .x((d) => d.tail[0])
    .y((d) => d.tail[1]);

  const mid = samples[Math.floor(samples.length / 2)];
  return {
    envelopePath: envelopeGen(samples) ?? "",
    topRailPath: railGen(samples) ?? "",
    arrows: samples.map((s) => ({ from: s.tail, to: s.head })),
    labelAnchor: mid.tail,
  };
}

export interface MomentArcGeometry {
  pathD: string;
  labelAnchor: Point2D;
}

/**
 * Build a curved moment arrow around `vector.origin`.
 * `ccw` defaults to true (counter-clockwise in world space => SVG sweep-flag 0).
 */
export function buildMomentArcPath(vector: IllustrationVector, projector: Projector): MomentArcGeometry {
  const [cx, cy] = projector.toScreen(vector.origin);
  const rawR = vector.radius ? vector.radius * projector.pxPerUnit : 22;
  const r = Math.max(15, Math.min(48, rawR));
  const ccw = vector.ccw !== false;

  // Sweep 235° around origin so the arrow head ends cleanly on the right/top quadrant
  const startDeg = ccw ? -55 : 235;
  const endDeg = ccw ? 180 : 0;
  const pStart: Point2D = [cx + r * Math.cos(startDeg * DEG_TO_RAD), cy - r * Math.sin(startDeg * DEG_TO_RAD)];
  const pEnd: Point2D = [cx + r * Math.cos(endDeg * DEG_TO_RAD), cy - r * Math.sin(endDeg * DEG_TO_RAD)];
  const sweep = ccw ? 0 : 1;

  return {
    pathD: `M ${pStart[0]} ${pStart[1]} A ${r} ${r} 0 1 ${sweep} ${pEnd[0]} ${pEnd[1]}`,
    labelAnchor: [cx, cy - r - 6],
  };
}
