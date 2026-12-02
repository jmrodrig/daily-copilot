import { polygonCentroid } from "d3-polygon";

import type { LabelAnchor, Point2D } from "../schema/scene";

export interface LabelCandidate {
  id: string;
  anchorX: number;
  anchorY: number;
  text: string;
  preferredAnchor?: LabelAnchor;
  priority?: number;
  /** Force a leader line regardless of displacement. */
  leader?: boolean;
  /** Optional tone/class tag passed through. */
  tone?: "default" | "muted" | "dim" | "datum";
}

export interface PlacedLabel extends LabelCandidate {
  x: number; // box center x
  y: number; // box center y
  width: number;
  height: number;
  needsLeader: boolean;
  leaderEnd: Point2D;
}

const CHAR_WIDTH_PX = 6.8;
const BOX_PAD_X = 8;
const BOX_HEIGHT_PX = 18;
const BASE_OFFSET_PX = 16;
const ITERATIONS = 24;
const LEADER_THRESHOLD_PX = 24;

/** Compute a polygon's centroid in screen space via `d3-polygon` `polygonCentroid`. */
export function computePolygonLabelAnchor(screenPoints: Point2D[]): Point2D {
  if (screenPoints.length >= 3) {
    const c = polygonCentroid(screenPoints);
    if (Number.isFinite(c[0]) && Number.isFinite(c[1])) return c;
  }
  if (screenPoints.length === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const [x, y] of screenPoints) {
    sx += x;
    sy += y;
  }
  return [sx / screenPoints.length, sy / screenPoints.length];
}

export interface FixedObstacle {
  x: number; // center x
  y: number; // center y
  width: number;
  height: number;
}

export function estimateLabelBox(text: string): { width: number; height: number } {
  const lines = text.split("\n");
  const maxLen = Math.max(1, ...lines.map((l) => l.length));
  return {
    width: Math.max(24, maxLen * CHAR_WIDTH_PX + BOX_PAD_X * 2),
    height: lines.length * 14 + (BOX_HEIGHT_PX - 14),
  };
}

function initialOffset(
  anchor: LabelAnchor | undefined,
  width: number,
  height: number,
  anchorX: number,
  anchorY: number,
  bounds: { width: number; height: number },
): Point2D {
  const dx = width / 2 + 12;
  const dy = height / 2 + BASE_OFFSET_PX;
  switch (anchor) {
    case "top":
      return [0, -dy];
    case "bottom":
      return [0, dy];
    case "left":
      return [-dx, 0];
    case "right":
      return [dx, 0];
    case "auto":
    default: {
      // Quadrant hint: push gently away from stage edges and center crowding.
      const cx = bounds.width / 2;
      const cy = bounds.height / 2;
      const preferTop = anchorY > cy ? 1 : -1;
      const preferRight = anchorX < cx ? -1 : 1;
      // Bias slightly upward unless near top edge
      const yOff = anchorY < 48 ? dy : anchorY > bounds.height - 48 ? -dy : preferTop * (dy * 0.85);
      const xOff = anchorX < 72 ? dx * 0.6 : anchorX > bounds.width - 72 ? -dx * 0.6 : preferRight * 6;
      return [xOff, yOff];
    }
  }
}

/** Point on the edge of the label box nearest to its anchor, for clean leader lines. */
function leaderTarget(anchorX: number, anchorY: number, x: number, y: number, w: number, h: number): Point2D {
  const hw = w / 2;
  const hh = h / 2;
  const dx = anchorX - x;
  const dy = anchorY - y;
  if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return [x, y];
  const tx = Math.abs(dx) > 1e-4 ? hw / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 1e-4 ? hh / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty, 1);
  return [x + dx * t, y + dy * t];
}

/**
 * Deterministic two-tier anti-collision label layout:
 * - Tier 1: initial placement via preferred anchor / quadrant hints.
 * - Tier 2: 24-iteration pairwise AABB repulsion + anchor tether spring + viewport clamping.
 * - Flags `needsLeader` when displaced past threshold or explicitly requested.
 */
export function solveLabelLayout(
  candidates: LabelCandidate[],
  viewport: { width: number; height: number; margin?: number },
  obstacles: FixedObstacle[] = [],
): PlacedLabel[] {
  if (!candidates.length) return [];

  const margin = viewport.margin ?? 14;
  const minXBound = margin;
  const maxXBound = Math.max(margin + 20, viewport.width - margin);
  const minYBound = margin;
  const maxYBound = Math.max(margin + 20, viewport.height - margin);

  // Deterministic ordering: higher priority first, then stable id order
  const ordered = [...candidates].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.id.localeCompare(b.id));

  const nodes = ordered.map((c) => {
    const { width, height } = estimateLabelBox(c.text);
    const [ox, oy] = initialOffset(c.preferredAnchor, width, height, c.anchorX, c.anchorY, viewport);
    const targetX = c.anchorX + ox;
    const targetY = c.anchorY + oy;
    return {
      candidate: c,
      x: targetX,
      y: targetY,
      targetX,
      targetY,
      width,
      height,
      weight: 1 / (1 + Math.max(0, c.priority ?? 0) * 0.25),
    };
  });

  const pad = 5;
  for (let iter = 0; iter < ITERATIONS; iter++) {
    // Pairwise AABB repulsion between movable labels
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const overlapX = (a.width + b.width) / 2 + pad - Math.abs(dx);
        const overlapY = (a.height + b.height) / 2 + pad - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          const totalW = a.weight + b.weight;
          const wa = a.weight / totalW;
          const wb = b.weight / totalW;
          if (overlapY <= overlapX) {
            const sign = dy === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dy);
            const push = overlapY * 0.58;
            a.y -= sign * push * wa;
            b.y += sign * push * wb;
          } else {
            const sign = dx === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dx);
            const push = overlapX * 0.58;
            a.x -= sign * push * wa;
            b.x += sign * push * wb;
          }
        }
      }
    }

    // Repel movable labels cleanly away from fixed obstacles (CAD dimension labels, glyphs)
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let k = 0; k < obstacles.length; k++) {
        const obs = obstacles[k];
        const dx = a.x - obs.x;
        const dy = a.y - obs.y;
        const overlapX = (a.width + obs.width) / 2 + pad - Math.abs(dx);
        const overlapY = (a.height + obs.height) / 2 + pad - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          if (overlapY <= overlapX) {
            const sign = dy === 0 ? (a.y <= viewport.height / 2 ? -1 : 1) : Math.sign(dy);
            a.y += sign * overlapY * 0.72;
          } else {
            const sign = dx === 0 ? (a.x <= viewport.width / 2 ? -1 : 1) : Math.sign(dx);
            a.x += sign * overlapX * 0.72;
          }
        }
      }
    }

    // Soft tether spring back toward preferred anchor position + viewport clamp
    for (const n of nodes) {
      n.x += (n.targetX - n.x) * 0.06;
      n.y += (n.targetY - n.y) * 0.06;
      const hw = n.width / 2;
      const hh = n.height / 2;
      n.x = Math.min(Math.max(n.x, minXBound + hw), Math.max(minXBound + hw, maxXBound - hw));
      n.y = Math.min(Math.max(n.y, minYBound + hh), Math.max(minYBound + hh, maxYBound - hh));
    }
  }

  return nodes.map((n) => {
    const dist = Math.hypot(n.x - n.candidate.anchorX, n.y - n.candidate.anchorY);
    const needsLeader = Boolean(n.candidate.leader) || dist > LEADER_THRESHOLD_PX + n.height / 2;
    return {
      ...n.candidate,
      x: n.x,
      y: n.y,
      width: n.width,
      height: n.height,
      needsLeader,
      leaderEnd: leaderTarget(n.candidate.anchorX, n.candidate.anchorY, n.x, n.y, n.width, n.height),
    };
  });
}
