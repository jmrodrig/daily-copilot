import { extent } from "d3-array";
import { scaleLinear, type ScaleLinear } from "d3-scale";

import type { IllustrationAspect, IllustrationBounds, IllustrationScene, Point2D } from "../schema/scene";
import { applyPathExaggeration } from "./exaggeration";

export interface StagePadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Projector {
  xScale: ScaleLinear<number, number>;
  yScale: ScaleLinear<number, number>;
  toScreen: (point: Point2D) => Point2D;
  toWorld: (screen: Point2D) => Point2D;
  pxPerUnitX: number;
  pxPerUnitY: number;
  pxPerUnit: number;
  bounds: IllustrationBounds;
  plotBox: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  worldRectToScreen: (x: number, y: number, width: number, height: number) => { x: number; y: number; width: number; height: number };
}

const DEFAULT_PADDING: StagePadding = { top: 44, right: 56, bottom: 54, left: 56 };

/** Collect cardinal angles (0, 90, 180, 270) falling inside a CCW sweep [startDeg, endDeg] for tight arc bounds. */
function arcBoundPoints(cx: number, cy: number, r: number, startDeg: number, endDeg: number): Point2D[] {
  const rad = (d: number) => (d * Math.PI) / 180;
  const pts: Point2D[] = [
    [cx + r * Math.cos(rad(startDeg)), cy + r * Math.sin(rad(startDeg))],
    [cx + r * Math.cos(rad(endDeg)), cy + r * Math.sin(rad(endDeg))],
  ];
  const lo = Math.min(startDeg, endDeg);
  const hi = Math.max(startDeg, endDeg);
  if (hi - lo >= 360) {
    return [
      [cx - r, cy - r],
      [cx + r, cy + r],
    ];
  }
  const firstStep = Math.ceil(lo / 90) * 90;
  for (let a = firstStep; a <= hi; a += 90) {
    pts.push([cx + r * Math.cos(rad(a)), cy + r * Math.sin(rad(a))]);
  }
  return pts;
}

/**
 * Compute world-space bounding box of a scene using `d3-array` `extent()`.
 * Respects `scene.bounds` verbatim when provided.
 */
export function computeSceneBounds(scene: IllustrationScene, exaggerationFactor = 1): IllustrationBounds {
  if (scene.bounds) {
    return {
      x: [scene.bounds.x[0], scene.bounds.x[1]],
      y: [scene.bounds.y[0], scene.bounds.y[1]],
    };
  }

  const xs: number[] = [];
  const ys: number[] = [];
  const push = ([x, y]: Point2D) => {
    if (Number.isFinite(x) && Number.isFinite(y)) {
      xs.push(x);
      ys.push(y);
    }
  };

  for (const shape of scene.shapes) {
    if (shape.kind === "polygon" || shape.kind === "polyline" || shape.kind === "spline") {
      for (const p of shape.points) push(p);
      if (shape.exaggeratedPoints) {
        const { points: deformed } = applyPathExaggeration(shape, exaggerationFactor, scene.exaggeration?.pivot);
        for (const p of deformed) push(p);
      }
    } else if (shape.kind === "rect") {
      push([shape.x, shape.y]);
      push([shape.x + shape.width, shape.y + shape.height]);
    } else if (shape.kind === "circle") {
      push([shape.cx - shape.r, shape.cy - shape.r]);
      push([shape.cx + shape.r, shape.cy + shape.r]);
    } else if (shape.kind === "arc") {
      for (const p of arcBoundPoints(shape.cx, shape.cy, shape.r, shape.startAngle, shape.endAngle)) {
        push(p);
      }
    }
  }

  for (const m of scene.markers ?? []) {
    push(m.at);
  }

  for (const v of scene.vectors ?? []) {
    push(v.origin);
    if (v.delta) {
      push([v.origin[0] + v.delta[0], v.origin[1] + v.delta[1]]);
    }
    if (v.distributed) {
      push(v.distributed.toOrigin);
      const td = v.distributed.toDelta ?? v.delta;
      if (td) {
        push([v.distributed.toOrigin[0] + td[0], v.distributed.toOrigin[1] + td[1]]);
      }
    }
    if (v.role === "moment" && v.radius) {
      push([v.origin[0] - v.radius, v.origin[1] - v.radius]);
      push([v.origin[0] + v.radius, v.origin[1] + v.radius]);
    }
  }

  for (const d of scene.dimensions ?? []) {
    push(d.from);
    push(d.to);
    if (d.center) push(d.center);
  }

  for (const a of scene.annotations ?? []) {
    push(a.at);
  }

  for (const datum of scene.datums ?? []) {
    if (datum.orientation === "horizontal") {
      ys.push(datum.value);
    } else {
      xs.push(datum.value);
    }
  }

  const [rawMinX, rawMaxX] = extent(xs);
  const [rawMinY, rawMaxY] = extent(ys);

  let minX = rawMinX ?? -1;
  let maxX = rawMaxX ?? 1;
  let minY = rawMinY ?? -1;
  let maxY = rawMaxY ?? 1;

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const refSpan = Math.max(spanX, spanY, 1);

  if (spanX < 1e-6) {
    const pad = refSpan * 0.25;
    minX -= pad;
    maxX += pad;
  }
  if (spanY < 1e-6) {
    const pad = refSpan * 0.25;
    minY -= pad;
    maxY += pad;
  }

  const padX = (maxX - minX) * 0.12;
  const padY = (maxY - minY) * 0.14;

  return {
    x: [minX - padX, maxX + padX],
    y: [minY - padY, maxY + padY],
  };
}

/**
 * Build a right-handed Cartesian projector (+X right, +Y up) using `d3-scale` `scaleLinear`.
 * - `isotropic`: uniform pixels-per-world-unit across X and Y, centered inside the plot box.
 * - `free`: fills X and Y independently (ideal for plots & beam schematics).
 */
export function createProjector(
  bounds: IllustrationBounds,
  viewport: { width: number; height: number; padding?: Partial<StagePadding> },
  aspect: IllustrationAspect = "isotropic",
): Projector {
  const pad: StagePadding = {
    top: viewport.padding?.top ?? DEFAULT_PADDING.top,
    right: viewport.padding?.right ?? DEFAULT_PADDING.right,
    bottom: viewport.padding?.bottom ?? DEFAULT_PADDING.bottom,
    left: viewport.padding?.left ?? DEFAULT_PADDING.left,
  };

  const width = Math.max(120, viewport.width);
  const height = Math.max(100, viewport.height);
  const plotLeft = Math.min(pad.left, width * 0.22);
  const plotRight = Math.max(plotLeft + 40, width - Math.min(pad.right, width * 0.22));
  const plotTop = Math.min(pad.top, height * 0.22);
  const plotBottom = Math.max(plotTop + 40, height - Math.min(pad.bottom, height * 0.24));
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;

  const dx = Math.max(bounds.x[1] - bounds.x[0], 1e-6);
  const dy = Math.max(bounds.y[1] - bounds.y[0], 1e-6);

  let domainX: [number, number] = [bounds.x[0], bounds.x[1]];
  let domainY: [number, number] = [bounds.y[0], bounds.y[1]];

  if (aspect === "isotropic") {
    const k = Math.min(plotWidth / dx, plotHeight / dy);
    const neededW = plotWidth / k;
    const neededH = plotHeight / k;
    const cx = (bounds.x[0] + bounds.x[1]) / 2;
    const cy = (bounds.y[0] + bounds.y[1]) / 2;
    domainX = [cx - neededW / 2, cx + neededW / 2];
    domainY = [cy - neededH / 2, cy + neededH / 2];
  }

  // +X right, +Y up (screen Y runs top-to-bottom, so yScale maps [minY, maxY] -> [plotBottom, plotTop])
  const xScale = scaleLinear().domain(domainX).range([plotLeft, plotRight]);
  const yScale = scaleLinear().domain(domainY).range([plotBottom, plotTop]);

  const pxPerUnitX = Math.abs(xScale(1) - xScale(0));
  const pxPerUnitY = Math.abs(yScale(1) - yScale(0));
  const pxPerUnit = aspect === "isotropic" ? Math.min(pxPerUnitX, pxPerUnitY) : (pxPerUnitX + pxPerUnitY) / 2;

  const toScreen = ([wx, wy]: Point2D): Point2D => [xScale(wx), yScale(wy)];
  const toWorld = ([sx, sy]: Point2D): Point2D => [xScale.invert(sx), yScale.invert(sy)];

  // World rect has (x, y) at lower-left, extending +width in +X and +height in +Y.
  const worldRectToScreen = (x: number, y: number, w: number, h: number) => {
    const x1 = xScale(x);
    const x2 = xScale(x + w);
    const yBottom = yScale(y);
    const yTop = yScale(y + h);
    return {
      x: Math.min(x1, x2),
      y: Math.min(yTop, yBottom),
      width: Math.abs(x2 - x1),
      height: Math.abs(yBottom - yTop),
    };
  };

  return {
    xScale,
    yScale,
    toScreen,
    toWorld,
    pxPerUnitX,
    pxPerUnitY,
    pxPerUnit,
    bounds: { x: domainX, y: domainY },
    plotBox: { left: plotLeft, top: plotTop, right: plotRight, bottom: plotBottom, width: plotWidth, height: plotHeight },
    worldRectToScreen,
  };
}
