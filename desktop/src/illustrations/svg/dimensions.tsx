import type { IllustrationDimension, Point2D } from "../schema/scene";
import { estimateLabelBox, type FixedObstacle } from "../engine/labelLayout";
import type { Projector } from "../engine/projector";
import type { IllustrationDefIds } from "./IllustrationDefs";

const DEG_TO_RAD = Math.PI / 180;
const EXT_GAP = 4;
const EXT_OVERSHOOT = 6;

/** Compute approximate screen-space label boxes for all dimensions so annotation labels never collide with them. */
export function computeDimensionLabelObstacles(dimensions: IllustrationDimension[], projector: Projector): FixedObstacle[] {
  const out: FixedObstacle[] = [];
  for (const dim of dimensions) {
    const box = estimateLabelBox(dim.label);
    const p1 = projector.toScreen(dim.from);
    const p2 = projector.toScreen(dim.to);
    if (dim.kind === "linear" || dim.kind === "aligned") {
      const dx = p2[0] - p1[0];
      const dy = p2[1] - p1[1];
      const offset = dim.offsetPx ?? 28;
      let cx = (p1[0] + p2[0]) / 2;
      let cy = (p1[1] + p2[1]) / 2;
      if (dim.kind === "linear" && (Math.abs(dy) < 1 || Math.abs(dx) >= Math.abs(dy) * 2.5)) {
        const dir = offset >= 0 ? -1 : 1;
        const baseY = dir < 0 ? Math.min(p1[1], p2[1]) : Math.max(p1[1], p2[1]);
        cy = baseY - offset + dir * 11;
      } else if (dim.kind === "linear" && (Math.abs(dx) < 1 || Math.abs(dy) > Math.abs(dx) * 2.5)) {
        const dir = offset >= 0 ? 1 : -1;
        const baseX = dir > 0 ? Math.max(p1[0], p2[0]) : Math.min(p1[0], p2[0]);
        cx = baseX + offset + dir * (box.width / 2 + 6);
      } else {
        const len = Math.hypot(dx, dy) || 1;
        let nx = dy / len;
        let ny = -dx / len;
        if (ny > 0.01 || (Math.abs(ny) <= 0.01 && nx < 0)) {
          nx = -nx;
          ny = -ny;
        }
        cx += nx * (offset + (offset >= 0 ? 11 : -11));
        cy += ny * (offset + (offset >= 0 ? 11 : -11));
      }
      out.push({ x: cx, y: cy, width: box.width, height: box.height });
    } else if (dim.kind === "diameter") {
      const span = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      const center: Point2D = dim.center ? projector.toScreen(dim.center) : [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
      if (span < 44) {
        const angle = -42 * DEG_TO_RAD;
        const leaderLen = Math.max(26, Math.abs(dim.offsetPx ?? 28));
        const ex = center[0] + (span / 2 + leaderLen) * Math.cos(angle) + 20 + box.width / 2;
        const ey = center[1] + (span / 2 + leaderLen) * Math.sin(angle);
        out.push({ x: ex, y: ey, width: box.width, height: box.height });
      } else {
        out.push({ x: center[0], y: center[1] - 11, width: box.width, height: box.height });
      }
    } else if (dim.kind === "radius") {
      const c = projector.toScreen(dim.center ?? dim.from);
      const t = projector.toScreen(dim.to);
      const len = Math.hypot(t[0] - c[0], t[1] - c[1]) || 1;
      const ux = (t[0] - c[0]) / len;
      const uy = (t[1] - c[1]) / len;
      const tailLen = Math.max(22, Math.abs(dim.offsetPx ?? 24));
      const shelfDir = ux >= 0 ? 1 : -1;
      const lx = t[0] + ux * tailLen + shelfDir * (18 + box.width / 2);
      const ly = t[1] + uy * tailLen;
      out.push({ x: lx, y: ly, width: box.width, height: box.height });
    } else if (dim.kind === "angular") {
      const c = projector.toScreen(dim.center ?? [0, 0]);
      const a1 = Math.atan2(p1[1] - c[1], p1[0] - c[0]);
      const a2 = Math.atan2(p2[1] - c[1], p2[0] - c[0]);
      let delta = a2 - a1;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      const midA = a1 + delta / 2;
      const r = Math.max(24, dim.offsetPx ? Math.abs(dim.offsetPx) : 44) + 14;
      out.push({ x: c[0] + r * Math.cos(midA), y: c[1] + r * Math.sin(midA), width: box.width, height: box.height });
    }
  }
  return out;
}

export interface DimensionGroupProps {
  dimensions: IllustrationDimension[];
  projector: Projector;
  defIds: IllustrationDefIds;
  zoomK: number;
}

/**
 * Pure React SVG CAD dimension primitives (`linear`, `aligned`, `angular`, `radius`, `diameter`).
 * Extension lines, double arrowheads, and haloed monospace labels stay legible across zoom levels.
 */
export function DimensionLayer({ dimensions, projector, defIds, zoomK }: DimensionGroupProps) {
  const invK = 1 / Math.max(zoomK, 0.05);
  return (
    <g data-layer="dimensions">
      {dimensions.map((dim) => (
        <DimensionItem key={dim.id} dim={dim} projector={projector} defIds={defIds} invK={invK} />
      ))}
    </g>
  );
}

function DimensionItem({
  dim,
  projector,
  defIds,
  invK,
}: {
  dim: IllustrationDimension;
  projector: Projector;
  defIds: IllustrationDefIds;
  invK: number;
}) {
  switch (dim.kind) {
    case "linear":
      return <LinearDimension dim={dim} projector={projector} defIds={defIds} invK={invK} aligned={false} />;
    case "aligned":
      return <LinearDimension dim={dim} projector={projector} defIds={defIds} invK={invK} aligned={true} />;
    case "angular":
      return <AngularDimension dim={dim} projector={projector} defIds={defIds} invK={invK} />;
    case "radius":
      return <RadiusDimension dim={dim} projector={projector} defIds={defIds} invK={invK} />;
    case "diameter":
      return <DiameterDimension dim={dim} projector={projector} defIds={defIds} invK={invK} />;
  }
}

/**
 * Linear or aligned CAD dimension.
 * Sign convention for `offsetPx`: positive offsets toward +Y / outward right-hand normal (upward on screen),
 * negative offsets toward -Y (downward on screen), matching world Cartesian expectations.
 */
function LinearDimension({
  dim,
  projector,
  defIds,
  invK,
  aligned,
}: {
  dim: IllustrationDimension;
  projector: Projector;
  defIds: IllustrationDefIds;
  invK: number;
  aligned: boolean;
}) {
  const p1 = projector.toScreen(dim.from);
  const p2 = projector.toScreen(dim.to);
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const rawOffset = dim.offsetPx ?? 28;
  const offset = rawOffset * invK;

  let d1: Point2D;
  let d2: Point2D;
  let nx = 0;
  let ny = 0;

  if (!aligned && (Math.abs(dy) < 1 || Math.abs(dx) >= Math.abs(dy) * 2.5)) {
    // Horizontal linear dimension: positive offsetPx goes UP on screen (-Y)
    const dir = offset >= 0 ? -1 : 1;
    const baseY = dir < 0 ? Math.min(p1[1], p2[1]) : Math.max(p1[1], p2[1]);
    const lineY = baseY - offset;
    d1 = [p1[0], lineY];
    d2 = [p2[0], lineY];
    nx = 0;
    ny = dir;
  } else if (!aligned && (Math.abs(dx) < 1 || Math.abs(dy) > Math.abs(dx) * 2.5)) {
    // Vertical linear dimension: positive offsetPx goes RIGHT on screen (+X)
    const dir = offset >= 0 ? 1 : -1;
    const baseX = dir > 0 ? Math.max(p1[0], p2[0]) : Math.min(p1[0], p2[0]);
    const lineX = baseX + offset;
    d1 = [lineX, p1[1]];
    d2 = [lineX, p2[1]];
    nx = dir;
    ny = 0;
  } else {
    // Aligned dimension parallel to segment p1 -> p2
    const len = Math.hypot(dx, dy) || 1;
    // Left-hand normal of (dx, dy) in screen coords corresponds to +Y outward normal when going +X
    nx = dy / len;
    ny = -dx / len;
    // Ensure positive offset points generally upward (-Y) or rightward (+X)
    if (ny > 0.01 || (Math.abs(ny) <= 0.01 && nx < 0)) {
      nx = -nx;
      ny = -ny;
    }
    d1 = [p1[0] + nx * offset, p1[1] + ny * offset];
    d2 = [p2[0] + nx * offset, p2[1] + ny * offset];
  }

  const extStart1 = stepAlong(p1, d1, EXT_GAP * invK);
  const extEnd1 = extendPast(p1, d1, EXT_OVERSHOOT * invK);
  const extStart2 = stepAlong(p2, d2, EXT_GAP * invK);
  const extEnd2 = extendPast(p2, d2, EXT_OVERSHOOT * invK);

  const mid: Point2D = [(d1[0] + d2[0]) / 2, (d1[1] + d2[1]) / 2];
  const spanPx = Math.hypot(d2[0] - d1[0], d2[1] - d1[1]);
  const useArrows = spanPx * (1 / invK) > 22;

  // Offset text cleanly outward from the dimension line (above/below for horizontal, beside for vertical)
  const isVertical = !aligned && Math.abs(nx) > 0.5 && Math.abs(ny) < 0.5;
  const labelShift = (isVertical ? 8 : 11) * invK;
  const dirSign = aligned && offset < 0 ? -1 : 1;
  const labelX = mid[0] + nx * labelShift * dirSign;
  const labelY = mid[1] + ny * labelShift * dirSign;
  const textAnchor = isVertical ? (nx > 0 ? "start" : "end") : "middle";

  return (
    <g data-dimension-id={dim.id}>
      <line
        x1={extStart1[0]}
        y1={extStart1[1]}
        x2={extEnd1[0]}
        y2={extEnd1[1]}
        stroke="var(--eng-teal)"
        strokeOpacity={0.55}
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
      />
      <line
        x1={extStart2[0]}
        y1={extStart2[1]}
        x2={extEnd2[0]}
        y2={extEnd2[1]}
        stroke="var(--eng-teal)"
        strokeOpacity={0.55}
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
      />
      <line
        x1={d1[0]}
        y1={d1[1]}
        x2={d2[0]}
        y2={d2[1]}
        stroke="var(--eng-teal)"
        strokeWidth={1.25}
        vectorEffect="non-scaling-stroke"
        markerStart={useArrows ? `url(#${defIds.arrowDimStart})` : undefined}
        markerEnd={useArrows ? `url(#${defIds.arrowDimEnd})` : undefined}
      />
      <g transform={`translate(${labelX}, ${labelY}) scale(${invK})`}>
        <text textAnchor={textAnchor} dominantBaseline="central" className="eng-label eng-label-dim">
          {dim.label}
        </text>
      </g>
    </g>
  );
}

function AngularDimension({
  dim,
  projector,
  defIds,
  invK,
}: {
  dim: IllustrationDimension;
  projector: Projector;
  defIds: IllustrationDefIds;
  invK: number;
}) {
  const c = projector.toScreen(dim.center ?? [0, 0]);
  const p1 = projector.toScreen(dim.from);
  const p2 = projector.toScreen(dim.to);

  const a1 = Math.atan2(p1[1] - c[1], p1[0] - c[0]);
  const a2 = Math.atan2(p2[1] - c[1], p2[0] - c[0]);
  let delta = a2 - a1;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;

  const baseDist = Math.min(Math.hypot(p1[0] - c[0], p1[1] - c[1]), Math.hypot(p2[0] - c[0], p2[1] - c[1]));
  const radius = Math.max(24 * invK, dim.offsetPx ? Math.abs(dim.offsetPx) * invK : Math.min(baseDist * 0.55, 64 * invK));

  const s1: Point2D = [c[0] + radius * Math.cos(a1), c[1] + radius * Math.sin(a1)];
  const s2: Point2D = [c[0] + radius * Math.cos(a2), c[1] + radius * Math.sin(a2)];
  const largeArc = Math.abs(delta) > Math.PI ? 1 : 0;
  const sweep = delta >= 0 ? 1 : 0;

  const midA = a1 + delta / 2;
  const labelR = radius + 14 * invK;
  const labelAt: Point2D = [c[0] + labelR * Math.cos(midA), c[1] + labelR * Math.sin(midA)];

  const ext1: Point2D = [c[0] + (radius + EXT_OVERSHOOT * invK) * Math.cos(a1), c[1] + (radius + EXT_OVERSHOOT * invK) * Math.sin(a1)];
  const ext2: Point2D = [c[0] + (radius + EXT_OVERSHOOT * invK) * Math.cos(a2), c[1] + (radius + EXT_OVERSHOOT * invK) * Math.sin(a2)];

  return (
    <g data-dimension-id={dim.id}>
      <line x1={c[0]} y1={c[1]} x2={ext1[0]} y2={ext1[1]} stroke="var(--eng-teal)" strokeOpacity={0.45} strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      <line x1={c[0]} y1={c[1]} x2={ext2[0]} y2={ext2[1]} stroke="var(--eng-teal)" strokeOpacity={0.45} strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      <path
        d={`M ${s1[0]} ${s1[1]} A ${radius} ${radius} 0 ${largeArc} ${sweep} ${s2[0]} ${s2[1]}`}
        fill="none"
        stroke="var(--eng-teal)"
        strokeWidth={1.25}
        vectorEffect="non-scaling-stroke"
        markerStart={`url(#${defIds.arrowDimStart})`}
        markerEnd={`url(#${defIds.arrowDimEnd})`}
      />
      <g transform={`translate(${labelAt[0]}, ${labelAt[1]}) scale(${invK})`}>
        <text textAnchor="middle" dominantBaseline="central" className="eng-label eng-label-dim">
          {dim.label}
        </text>
      </g>
    </g>
  );
}

function RadiusDimension({
  dim,
  projector,
  defIds,
  invK,
}: {
  dim: IllustrationDimension;
  projector: Projector;
  defIds: IllustrationDefIds;
  invK: number;
}) {
  const c = projector.toScreen(dim.center ?? dim.from);
  const target = projector.toScreen(dim.to);
  const dx = target[0] - c[0];
  const dy = target[1] - c[1];
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;

  // Extend a leader past the arc point for clean label readability
  const tailLen = Math.max(22 * invK, Math.abs(dim.offsetPx ?? 24) * invK);
  const elbow: Point2D = [target[0] + ux * tailLen, target[1] + uy * tailLen];
  const shelfDir = ux >= 0 ? 1 : -1;
  const shelfEnd: Point2D = [elbow[0] + shelfDir * 14 * invK, elbow[1]];

  return (
    <g data-dimension-id={dim.id}>
      <circle cx={c[0]} cy={c[1]} r={2 * invK} fill="var(--eng-teal)" />
      <line
        x1={c[0]}
        y1={c[1]}
        x2={target[0]}
        y2={target[1]}
        stroke="var(--eng-teal)"
        strokeWidth={1.25}
        vectorEffect="non-scaling-stroke"
        markerEnd={`url(#${defIds.arrowDimEnd})`}
      />
      <polyline
        points={`${target[0]},${target[1]} ${elbow[0]},${elbow[1]} ${shelfEnd[0]},${shelfEnd[1]}`}
        fill="none"
        stroke="var(--eng-teal)"
        strokeOpacity={0.75}
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
      />
      <g transform={`translate(${shelfEnd[0] + shelfDir * 4 * invK}, ${shelfEnd[1]}) scale(${invK})`}>
        <text textAnchor={shelfDir > 0 ? "start" : "end"} dominantBaseline="central" className="eng-label eng-label-dim">
          {dim.label}
        </text>
      </g>
    </g>
  );
}

function DiameterDimension({
  dim,
  projector,
  defIds,
  invK,
}: {
  dim: IllustrationDimension;
  projector: Projector;
  defIds: IllustrationDefIds;
  invK: number;
}) {
  const p1 = projector.toScreen(dim.from);
  const p2 = projector.toScreen(dim.to);
  const spanPx = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  const center: Point2D = dim.center ? projector.toScreen(dim.center) : [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];

  // If the circle is small on screen (e.g. M12 bolt hole on a 600 mm plate), pull an angled CAD leader outside!
  const tight = spanPx / invK < 44;
  if (tight) {
    const angle = -42 * DEG_TO_RAD;
    const edgePt: Point2D = [center[0] + (spanPx / 2) * Math.cos(angle), center[1] + (spanPx / 2) * Math.sin(angle)];
    const leaderLen = Math.max(26 * invK, Math.abs(dim.offsetPx ?? 28) * invK);
    const elbow: Point2D = [edgePt[0] + leaderLen * Math.cos(angle), edgePt[1] + leaderLen * Math.sin(angle)];
    const shelfEnd: Point2D = [elbow[0] + 16 * invK, elbow[1]];
    return (
      <g data-dimension-id={dim.id}>
        <line
          x1={p1[0]}
          y1={p1[1]}
          x2={p2[0]}
          y2={p2[1]}
          stroke="var(--eng-teal)"
          strokeOpacity={0.7}
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
        <polyline
          points={`${shelfEnd[0]},${shelfEnd[1]} ${elbow[0]},${elbow[1]} ${edgePt[0]},${edgePt[1]}`}
          fill="none"
          stroke="var(--eng-teal)"
          strokeWidth={1.2}
          vectorEffect="non-scaling-stroke"
          markerEnd={`url(#${defIds.arrowDimEnd})`}
        />
        <g transform={`translate(${shelfEnd[0] + 4 * invK}, ${shelfEnd[1]}) scale(${invK})`}>
          <text textAnchor="start" dominantBaseline="central" className="eng-label eng-label-dim">
            {dim.label}
          </text>
        </g>
      </g>
    );
  }

  return (
    <g data-dimension-id={dim.id}>
      <line
        x1={p1[0]}
        y1={p1[1]}
        x2={p2[0]}
        y2={p2[1]}
        stroke="var(--eng-teal)"
        strokeWidth={1.25}
        vectorEffect="non-scaling-stroke"
        markerStart={`url(#${defIds.arrowDimStart})`}
        markerEnd={`url(#${defIds.arrowDimEnd})`}
      />
      <g transform={`translate(${center[0]}, ${center[1] - 10 * invK}) scale(${invK})`}>
        <text textAnchor="middle" dominantBaseline="central" className="eng-label eng-label-dim">
          {dim.label}
        </text>
      </g>
    </g>
  );
}

function stepAlong(from: Point2D, to: Point2D, dist: number): Point2D {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const len = Math.hypot(dx, dy);
  if (len <= dist || len < 1e-4) return from;
  return [from[0] + (dx / len) * dist, from[1] + (dy / len) * dist];
}

function extendPast(from: Point2D, to: Point2D, extra: number): Point2D {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return to;
  return [to[0] + (dx / len) * extra, to[1] + (dy / len) * extra];
}
