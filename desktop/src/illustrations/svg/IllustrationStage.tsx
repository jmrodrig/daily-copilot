import { bisector } from "d3-array";
import { select } from "d3-selection";
import { zoom as d3Zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from "d3-zoom";
import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

import type {
  IllustrationScene,
  IllustrationShape,
  Point2D,
  ShapeRole,
  VectorRole,
} from "../schema/scene";
import { applyPathExaggeration } from "../engine/exaggeration";
import { computePolygonLabelAnchor, solveLabelLayout, type LabelCandidate } from "../engine/labelLayout";
import {
  buildArcPathD,
  buildCircleGeometry,
  buildDistributedLoadComb,
  buildMomentArcPath,
  buildPathShapeD,
  buildRectGeometry,
} from "../engine/paths";
import { computeSceneBounds, createProjector, type Projector } from "../engine/projector";
import { computeDimensionLabelObstacles, DimensionLayer } from "./dimensions";
import { EngineeringGlyph } from "./glyphs/EngineeringGlyphs";
import { IllustrationDefs, makeDefIds } from "./IllustrationDefs";

export interface HoverTarget {
  id: string;
  kind: "marker" | "shape" | "vector";
  title: string;
  subtitle?: string;
  world: Point2D;
  screen: Point2D;
  meta?: Record<string, string | number>;
}

export interface CursorReadout {
  world: Point2D;
  screen: Point2D;
}

export interface IllustrationStageHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
  getTransform: () => ZoomTransform;
  getSvgElement: () => SVGSVGElement | null;
  screenToWorld: (screenPt: Point2D) => Point2D;
}

export interface IllustrationStageProps {
  scene: IllustrationScene;
  exaggerationFactor?: number;
  /** Explicit pixel width; omit to size responsively via ResizeObserver. */
  width?: number;
  /** Explicit pixel height; omit to size responsively via ResizeObserver. */
  height?: number;
  interactive?: boolean;
  /** When true, bare mouse wheel zooms (fullscreen); otherwise Ctrl/Cmd+wheel zooms so parent scroll stays natural. */
  captureWheel?: boolean;
  themeOverride?: "light";
  onZoomChange?: (k: number, pxPerUnit: number) => void;
  onCursorMove?: (cursor: CursorReadout | null) => void;
  onHoverTarget?: (target: HoverTarget | null) => void;
  className?: string;
}

interface SnapItem {
  id: string;
  kind: "marker" | "shape" | "vector";
  title: string;
  subtitle?: string;
  x: number;
  y: number;
  world: Point2D;
  meta?: Record<string, string | number>;
  priority: number;
}

const snapBisector = bisector<SnapItem, number>((d) => d.x).left;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 10;

function roleStroke(role: ShapeRole, custom?: string): string {
  if (custom) return custom;
  switch (role) {
    case "primary":
      return "var(--eng-primary)";
    case "section":
      return "var(--eng-primary)";
    case "reference":
      return "var(--eng-ref)";
    case "envelope":
      return "var(--eng-blue)";
    case "hidden":
      return "var(--eng-muted)";
    case "construction":
      return "var(--eng-ref)";
  }
}

function roleStrokeWidth(role: ShapeRole): number {
  switch (role) {
    case "primary":
      return 2.1;
    case "section":
      return 1.85;
    case "envelope":
      return 1.4;
    case "reference":
      return 1.25;
    case "hidden":
      return 1.1;
    case "construction":
      return 0.95;
  }
}

function roleDash(role: ShapeRole): string | undefined {
  switch (role) {
    case "hidden":
      return "5 4";
    case "construction":
      return "8 4 2 4";
    case "reference":
      return "6 4";
    default:
      return undefined;
  }
}

function vectorColor(role: VectorRole): string {
  switch (role) {
    case "force":
      return "var(--eng-amber)";
    case "reaction":
      return "var(--eng-teal)";
    case "velocity":
      return "var(--eng-blue)";
    case "moment":
      return "var(--eng-violet)";
  }
}

function vectorMarkerEnd(role: VectorRole, defIds: ReturnType<typeof makeDefIds>): string {
  switch (role) {
    case "force":
      return `url(#${defIds.arrowForce})`;
    case "reaction":
      return `url(#${defIds.arrowReaction})`;
    case "velocity":
      return `url(#${defIds.arrowVelocity})`;
    case "moment":
      return `url(#${defIds.arrowMoment})`;
  }
}

function datumDash(style?: "dashed" | "centerline" | "solid"): string | undefined {
  if (style === "solid") return undefined;
  if (style === "centerline") return "12 4 2.5 4";
  return "6 4";
}

function shapeBaseFill(shape: IllustrationShape): string {
  if (shape.fill) return shape.fill;
  if (shape.kind === "polyline" || shape.kind === "spline" || shape.kind === "arc") return "none";
  if (shape.role === "section") return "var(--eng-primary-fill)";
  if (shape.role === "envelope") return "var(--eng-blue)";
  if (shape.role === "primary" && shape.kind === "polygon") return "var(--eng-primary-fill)";
  return "none";
}

function shapeFillOpacity(shape: IllustrationShape): number {
  if (shape.fill) return shape.role === "envelope" ? 0.22 : 0.28;
  if (shape.role === "envelope") return 0.14;
  return 1;
}

/**
 * Layer 3 Procedural Inline SVG Renderer.
 * Renders strict Z-ordered `<g>` layers (`backdrop`, `datums`, `reference`, `primary`, `vectors`,
 * `dimensions`, `markers`, `annotations`, `interaction`) with `vector-effect="non-scaling-stroke"`,
 * `d3-zoom` pan/zoom, and `d3-array` bisector hover snapping. Never uses `dangerouslySetInnerHTML`.
 */
export const IllustrationStage = forwardRef<IllustrationStageHandle, IllustrationStageProps>(function IllustrationStage(
  {
    scene,
    exaggerationFactor = 1,
    width: explicitWidth,
    height: explicitHeight,
    interactive = true,
    captureWheel = false,
    themeOverride,
    onZoomChange,
    onCursorMove,
    onHoverTarget,
    className = "",
  },
  ref,
) {
  const rawId = useId();
  const defIds = useMemo(() => makeDefIds(rawId), [rawId]);
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const zoomBehaviorRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const [measured, setMeasured] = useState({ width: explicitWidth ?? 640, height: explicitHeight ?? 360 });
  const [transform, setTransform] = useState<ZoomTransform>(() => zoomIdentity);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const width = explicitWidth ?? measured.width;
  const height = explicitHeight ?? measured.height;

  // Responsive container measurement when explicit dimensions aren't supplied
  useEffect(() => {
    if (explicitWidth !== undefined && explicitHeight !== undefined) return;
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.max(160, Math.round(el.clientWidth));
      const h = Math.max(120, Math.round(el.clientHeight));
      setMeasured((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [explicitWidth, explicitHeight]);

  // Projection
  const bounds = useMemo(() => computeSceneBounds(scene, exaggerationFactor), [scene, exaggerationFactor]);
  const projector: Projector = useMemo(
    () => createProjector(bounds, { width, height }, scene.aspect),
    [bounds, width, height, scene.aspect],
  );

  // Notify parent when zoom or projection scale updates
  useEffect(() => {
    onZoomChange?.(transform.k, projector.pxPerUnit * transform.k);
  }, [transform.k, projector.pxPerUnit, onZoomChange]);

  // Attach d3-zoom when interactive
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !interactive) {
      setTransform(zoomIdentity);
      zoomBehaviorRef.current = null;
      return;
    }

    const behavior = d3Zoom<SVGSVGElement, unknown>()
      .scaleExtent([MIN_ZOOM, MAX_ZOOM])
      .filter((event: Event) => {
        if (event.type === "wheel") {
          const we = event as WheelEvent;
          return captureWheel || we.ctrlKey || we.metaKey;
        }
        if (event.type === "dblclick") return false;
        const me = event as MouseEvent;
        return !me.button;
      })
      .on("zoom", (event: { transform: ZoomTransform }) => {
        setTransform(event.transform);
      });

    zoomBehaviorRef.current = behavior;
    const sel = select(svg);
    sel.call(behavior);

    return () => {
      sel.on(".zoom", null);
      zoomBehaviorRef.current = null;
    };
  }, [interactive, captureWheel]);

  // Imperative API for parent controls & markup modal world-coordinate projection
  const transformRef = useRef(transform);
  transformRef.current = transform;
  const projectorRef = useRef(projector);
  projectorRef.current = projector;

  useImperativeHandle(
    ref,
    () => ({
      zoomIn: () => {
        if (!svgRef.current || !zoomBehaviorRef.current) return;
        select(svgRef.current).call(zoomBehaviorRef.current.scaleBy, 1.3);
      },
      zoomOut: () => {
        if (!svgRef.current || !zoomBehaviorRef.current) return;
        select(svgRef.current).call(zoomBehaviorRef.current.scaleBy, 1 / 1.3);
      },
      fit: () => {
        if (!svgRef.current || !zoomBehaviorRef.current) {
          setTransform(zoomIdentity);
          return;
        }
        select(svgRef.current).call(zoomBehaviorRef.current.transform, zoomIdentity);
      },
      getTransform: () => transformRef.current,
      getSvgElement: () => svgRef.current,
      screenToWorld: ([sx, sy]: Point2D): Point2D => {
        const [bx, by] = transformRef.current.invert([sx, sy]);
        return projectorRef.current.toWorld([bx, by]);
      },
    }),
    [],
  );

  // Grid ticks
  const gridLines = useMemo(() => {
    if (scene.grid === false) return null;
    const xTicks = projector.xScale.ticks(Math.max(4, Math.min(12, Math.round(width / 70))));
    const yTicks = projector.yScale.ticks(Math.max(3, Math.min(10, Math.round(height / 65))));
    return { xTicks, yTicks };
  }, [scene.grid, projector, width, height]);

  // Classify shapes into reference vs primary layers
  const { referenceShapes, primaryShapes } = useMemo(() => {
    const refList: IllustrationShape[] = [];
    const primList: IllustrationShape[] = [];
    for (const s of scene.shapes) {
      if (s.role === "primary" || s.role === "section") primList.push(s);
      else refList.push(s);
    }
    return { referenceShapes: refList, primaryShapes: primList };
  }, [scene.shapes]);

  // Precompute vector geometry
  const vectorGeoms = useMemo(() => {
    return (scene.vectors ?? []).map((v) => {
      if (v.role === "moment") {
        return { vector: v, kind: "moment" as const, moment: buildMomentArcPath(v, projector) };
      }
      if (v.distributed && v.delta) {
        return { vector: v, kind: "distributed" as const, comb: buildDistributedLoadComb(v, projector) };
      }
      const start = projector.toScreen(v.origin);
      const d = v.delta ?? [0, 0];
      const end = projector.toScreen([v.origin[0] + d[0], v.origin[1] + d[1]]);
      return { vector: v, kind: "arrow" as const, start, end };
    });
  }, [scene.vectors, projector]);

  // Gather label candidates + snap targets
  const { placedLabels, snapItems } = useMemo(() => {
    const candidates: LabelCandidate[] = [];
    const snaps: SnapItem[] = [];

    // Shapes: label anchors + hover snap points
    for (const shape of scene.shapes) {
      let anchor: Point2D;
      let worldCenter: Point2D;
      if (shape.kind === "rect") {
        const g = buildRectGeometry(shape, projector);
        anchor = [g.x + g.width / 2, g.y + g.height / 2];
        worldCenter = [shape.x + shape.width / 2, shape.y + shape.height / 2];
      } else if (shape.kind === "circle") {
        const g = buildCircleGeometry(shape, projector);
        anchor = [g.cx, g.cy];
        worldCenter = [shape.cx, shape.cy];
      } else if (shape.kind === "arc") {
        const midRad = (((shape.startAngle + shape.endAngle) / 2) * Math.PI) / 180;
        worldCenter = [shape.cx + shape.r * Math.cos(midRad), shape.cy + shape.r * Math.sin(midRad)];
        anchor = projector.toScreen(worldCenter);
      } else {
        const { points } = applyPathExaggeration(shape, exaggerationFactor, scene.exaggeration?.pivot);
        const screenPts = points.map((p) => projector.toScreen(p));
        anchor =
          shape.kind === "polygon"
            ? computePolygonLabelAnchor(screenPts)
            : screenPts[Math.floor(screenPts.length / 2)] ?? [0, 0];
        const midWorld = points[Math.floor(points.length / 2)] ?? [0, 0];
        worldCenter =
          shape.kind === "polygon" ? projector.toWorld(anchor) : midWorld;
        // Sample up to 12 points along curve for responsive hover snapping
        const step = Math.max(1, Math.floor(points.length / 12));
        for (let i = 0; i < points.length; i += step) {
          const sp = screenPts[i];
          snaps.push({
            id: shape.id,
            kind: "shape",
            title: shape.label || shape.id,
            subtitle: shape.tooltip,
            x: sp[0],
            y: sp[1],
            world: points[i],
            priority: 1,
          });
        }
      }

      if (shape.label) {
        candidates.push({
          id: `shape:${shape.id}`,
          anchorX: anchor[0],
          anchorY: anchor[1],
          text: shape.label,
          preferredAnchor: "auto",
          priority: shape.role === "primary" ? 4 : 2,
          tone: shape.role === "reference" || shape.role === "construction" ? "muted" : "default",
        });
      }

      snaps.push({
        id: shape.id,
        kind: "shape",
        title: shape.label || shape.id,
        subtitle: shape.tooltip,
        x: anchor[0],
        y: anchor[1],
        world: worldCenter,
        priority: shape.tooltip ? 2 : 1,
      });
    }

    // Markers
    for (const m of scene.markers ?? []) {
      const [sx, sy] = projector.toScreen(m.at);
      if (m.label) {
        candidates.push({
          id: `marker:${m.id}`,
          anchorX: sx,
          anchorY: sy,
          text: m.label,
          preferredAnchor: m.anchor ?? "auto",
          priority: (m.priority ?? 5) + 5,
        });
      }
      snaps.push({
        id: m.id,
        kind: "marker",
        title: m.label || `${m.glyph.toUpperCase()} (${m.id})`,
        subtitle: m.glyph,
        x: sx,
        y: sy,
        world: m.at,
        meta: m.meta,
        priority: 10,
      });
    }

    // Vectors
    for (const vg of vectorGeoms) {
      const v = vg.vector;
      let anchor: Point2D;
      let worldPt: Point2D = v.origin;
      if (vg.kind === "moment") {
        anchor = vg.moment.labelAnchor;
      } else if (vg.kind === "distributed" && vg.comb) {
        anchor = vg.comb.labelAnchor;
        if (v.distributed) {
          worldPt = [(v.origin[0] + v.distributed.toOrigin[0]) / 2, (v.origin[1] + v.distributed.toOrigin[1]) / 2];
        }
      } else if (vg.kind === "arrow") {
        anchor = [(vg.start[0] + vg.end[0]) / 2, (vg.start[1] + vg.end[1]) / 2];
        worldPt = v.origin;
      } else {
        continue;
      }

      if (v.label) {
        candidates.push({
          id: `vector:${v.id}`,
          anchorX: anchor[0],
          anchorY: anchor[1],
          text: v.label,
          preferredAnchor: vg.kind === "moment" ? "top" : "auto",
          priority: 7,
        });
      }
      snaps.push({
        id: v.id,
        kind: "vector",
        title: v.label || `${v.role} (${v.id})`,
        subtitle: v.role,
        x: anchor[0],
        y: anchor[1],
        world: worldPt,
        priority: 6,
      });
    }

    // Annotations
    for (const ann of scene.annotations ?? []) {
      const [sx, sy] = projector.toScreen(ann.at);
      candidates.push({
        id: `ann:${ann.id}`,
        anchorX: sx,
        anchorY: sy,
        text: ann.text,
        preferredAnchor: ann.anchor ?? "auto",
        priority: 8,
        leader: ann.leader,
      });
    }

    const dimObstacles = computeDimensionLabelObstacles(scene.dimensions ?? [], projector);
    const placed = solveLabelLayout(candidates, { width, height, margin: 16 }, dimObstacles);
    snaps.sort((a, b) => a.x - b.x);
    return { placedLabels: placed, snapItems: snaps };
  }, [scene, projector, exaggerationFactor, vectorGeoms, width, height]);

  // Bisector hover snapping + live cursor world coordinates
  function handlePointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    if (!interactive) return;
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [bx, by] = transform.invert([sx, sy]);
    const world = projector.toWorld([bx, by]);
    onCursorMove?.({ world, screen: [sx, sy] });

    if (!snapItems.length) {
      if (hoveredId !== null) {
        setHoveredId(null);
        onHoverTarget?.(null);
      }
      return;
    }

    const reachBase = 20 / Math.max(transform.k, 0.5);
    const idx = snapBisector(snapItems, bx);
    let best: SnapItem | null = null;
    let bestScore = Infinity;

    // Scan left and right from bisector index within reachBase
    for (let dir = -1; dir <= 1; dir += 2) {
      for (let i = dir === -1 ? idx - 1 : idx; i >= 0 && i < snapItems.length; i += dir) {
        const item = snapItems[i];
        const dx = Math.abs(item.x - bx);
        if (dx > reachBase) break;
        const dist = Math.hypot(dx, item.y - by);
        if (dist <= reachBase) {
          // Prioritize markers slightly over shape centroids when equally close
          const score = dist - item.priority * 0.6;
          if (score < bestScore) {
            bestScore = score;
            best = item;
          }
        }
      }
    }

    if (best) {
      const snappedScreen: Point2D = [transform.applyX(best.x), transform.applyY(best.y)];
      setHoveredId(best.id);
      onHoverTarget?.({
        id: best.id,
        kind: best.kind,
        title: best.title,
        subtitle: best.subtitle,
        world: best.world,
        screen: snappedScreen,
        meta: best.meta,
      });
    } else if (hoveredId !== null) {
      setHoveredId(null);
      onHoverTarget?.(null);
    }
  }

  function handlePointerLeave() {
    if (!interactive) return;
    setHoveredId(null);
    onCursorMove?.(null);
    onHoverTarget?.(null);
  }

  const invK = 1 / Math.max(transform.k, 0.05);
  const hoveredSnap = hoveredId ? snapItems.find((s) => s.id === hoveredId) ?? null : null;

  const renderShape = (shape: IllustrationShape) => {
    const stroke = roleStroke(shape.role, shape.stroke);
    const strokeWidth = roleStrokeWidth(shape.role);
    const dash = roleDash(shape.role);
    const baseFill = shapeBaseFill(shape);
    const fillOpacity = shapeFillOpacity(shape);
    const hatchId =
      "hatch" in shape && shape.hatch && shape.hatch !== "none" ? defIds.hatch[shape.hatch] : null;
    const isHovered = hoveredId === shape.id;

    if (shape.kind === "rect") {
      const g = buildRectGeometry(shape, projector);
      return (
        <g key={shape.id} data-shape-id={shape.id}>
          <rect
            x={g.x}
            y={g.y}
            width={g.width}
            height={g.height}
            rx={g.rx}
            ry={g.ry}
            fill={baseFill}
            fillOpacity={fillOpacity}
            stroke={isHovered ? "var(--eng-amber)" : stroke}
            strokeWidth={isHovered ? strokeWidth + 0.8 : strokeWidth}
            strokeDasharray={dash}
            vectorEffect="non-scaling-stroke"
          />
          {hatchId && (
            <rect
              x={g.x}
              y={g.y}
              width={g.width}
              height={g.height}
              rx={g.rx}
              ry={g.ry}
              fill={`url(#${hatchId})`}
              stroke="none"
              pointerEvents="none"
            />
          )}
        </g>
      );
    }

    if (shape.kind === "circle") {
      const g = buildCircleGeometry(shape, projector);
      return (
        <g key={shape.id} data-shape-id={shape.id}>
          {g.isCircle ? (
            <>
              <circle
                cx={g.cx}
                cy={g.cy}
                r={g.rx}
                fill={baseFill}
                fillOpacity={fillOpacity}
                stroke={isHovered ? "var(--eng-amber)" : stroke}
                strokeWidth={isHovered ? strokeWidth + 0.8 : strokeWidth}
                strokeDasharray={dash}
                vectorEffect="non-scaling-stroke"
              />
              {hatchId && <circle cx={g.cx} cy={g.cy} r={g.rx} fill={`url(#${hatchId})`} stroke="none" pointerEvents="none" />}
            </>
          ) : (
            <>
              <ellipse
                cx={g.cx}
                cy={g.cy}
                rx={g.rx}
                ry={g.ry}
                fill={baseFill}
                fillOpacity={fillOpacity}
                stroke={isHovered ? "var(--eng-amber)" : stroke}
                strokeWidth={isHovered ? strokeWidth + 0.8 : strokeWidth}
                strokeDasharray={dash}
                vectorEffect="non-scaling-stroke"
              />
              {hatchId && (
                <ellipse cx={g.cx} cy={g.cy} rx={g.rx} ry={g.ry} fill={`url(#${hatchId})`} stroke="none" pointerEvents="none" />
              )}
            </>
          )}
        </g>
      );
    }

    if (shape.kind === "arc") {
      const d = buildArcPathD(shape, projector);
      if (!d) return null;
      return (
        <path
          key={shape.id}
          data-shape-id={shape.id}
          d={d}
          fill={shape.fill ?? "none"}
          fillOpacity={shape.fill ? 0.2 : 1}
          stroke={isHovered ? "var(--eng-amber)" : stroke}
          strokeWidth={isHovered ? strokeWidth + 0.8 : strokeWidth}
          strokeDasharray={dash}
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      );
    }

    // polygon | polyline | spline
    const { points: activePts, isDeformed } = applyPathExaggeration(shape, exaggerationFactor, scene.exaggeration?.pivot);
    const activeD = buildPathShapeD(shape, activePts, projector);
    const ghostD = isDeformed && exaggerationFactor > 1 ? buildPathShapeD(shape, shape.points, projector) : null;

    return (
      <g key={shape.id} data-shape-id={shape.id}>
        {ghostD && (
          <path
            d={ghostD}
            fill="none"
            stroke="var(--eng-ref)"
            strokeOpacity={0.55}
            strokeWidth={1.1}
            strokeDasharray="4 4"
            vectorEffect="non-scaling-stroke"
          />
        )}
        <path
          d={activeD}
          fill={baseFill}
          fillOpacity={fillOpacity}
          stroke={isHovered ? "var(--eng-amber)" : stroke}
          strokeWidth={isHovered ? strokeWidth + 0.8 : strokeWidth}
          strokeDasharray={dash}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
        {hatchId && shape.kind !== "polyline" && (
          <path d={activeD} fill={`url(#${hatchId})`} stroke="none" pointerEvents="none" />
        )}
      </g>
    );
  };

  return (
    <div
      ref={containerRef}
      data-eng-theme={themeOverride}
      className={`relative h-full w-full overflow-hidden select-none ${interactive ? "cursor-grab active:cursor-grabbing" : ""} ${className}`}
      style={{
        ...(explicitWidth !== undefined ? { width: explicitWidth } : {}),
        ...(explicitHeight !== undefined ? { height: explicitHeight } : {}),
      }}
    >
      <svg
        ref={svgRef}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={scene.title || "Technical illustration"}
        className="eng-stage-svg"
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
      >
        <IllustrationDefs ids={defIds} datums={scene.datums} />

        {/* Explicit stage background rect (important for standalone SVG/PNG export) */}
        <rect x={0} y={0} width={width} height={height} fill="var(--eng-stage)" data-layer="stage-bg" />

        <g transform={transform.toString()}>
          {/* 1. Backdrop (engineering grid) */}
          <g data-layer="backdrop">
            {gridLines && (
              <>
                {gridLines.xTicks.map((t, i) => {
                  const x = projector.xScale(t);
                  const major = i % 2 === 0 || Math.abs(t) < 1e-9;
                  return (
                    <line
                      key={`gx-${t}`}
                      x1={x}
                      y1={-height * 2}
                      x2={x}
                      y2={height * 3}
                      stroke={major ? "var(--eng-grid-major)" : "var(--eng-grid)"}
                      strokeWidth={Math.abs(t) < 1e-9 ? 1.15 : 0.8}
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                })}
                {gridLines.yTicks.map((t, i) => {
                  const y = projector.yScale(t);
                  const major = i % 2 === 0 || Math.abs(t) < 1e-9;
                  return (
                    <line
                      key={`gy-${t}`}
                      x1={-width * 2}
                      y1={y}
                      x2={width * 3}
                      y2={y}
                      stroke={major ? "var(--eng-grid-major)" : "var(--eng-grid)"}
                      strokeWidth={Math.abs(t) < 1e-9 ? 1.15 : 0.8}
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                })}
              </>
            )}
          </g>

          {/* 2. Datums (waterlines, centerlines, baselines) */}
          <g data-layer="datums">
            {(scene.datums ?? []).map((datum) => {
              if (datum.orientation === "horizontal") {
                const y = projector.yScale(datum.value);
                return (
                  <g key={datum.id} data-datum-id={datum.id}>
                    {datum.fillBelow && (
                      <rect
                        x={-width * 2}
                        y={y}
                        width={width * 5}
                        height={height * 3}
                        fill={`url(#${defIds.datumFill(datum.id)})`}
                        pointerEvents="none"
                      />
                    )}
                    <line
                      x1={-width * 2}
                      y1={y}
                      x2={width * 3}
                      y2={y}
                      stroke="var(--eng-datum)"
                      strokeWidth={1.3}
                      strokeDasharray={datumDash(datum.style)}
                      vectorEffect="non-scaling-stroke"
                    />
                    {datum.label && (
                      <g transform={`translate(${projector.plotBox.right - 8}, ${y - 8 * invK}) scale(${invK})`}>
                        <text textAnchor="end" dominantBaseline="auto" className="eng-label eng-label-datum">
                          {datum.label}
                        </text>
                      </g>
                    )}
                  </g>
                );
              }
              const x = projector.xScale(datum.value);
              return (
                <g key={datum.id} data-datum-id={datum.id}>
                  <line
                    x1={x}
                    y1={-height * 2}
                    x2={x}
                    y2={height * 3}
                    stroke="var(--eng-datum)"
                    strokeWidth={1.2}
                    strokeDasharray={datumDash(datum.style ?? "centerline")}
                    vectorEffect="non-scaling-stroke"
                  />
                  {datum.label && (
                    <g transform={`translate(${x + 6 * invK}, ${projector.plotBox.top + 8}) scale(${invK})`}>
                      <text textAnchor="start" dominantBaseline="hanging" className="eng-label eng-label-datum">
                        {datum.label}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </g>

          {/* 3. Reference shapes (reference, construction, hidden, envelope) */}
          <g data-layer="reference">{referenceShapes.map(renderShape)}</g>

          {/* 4. Primary shapes (primary, section) */}
          <g data-layer="primary">{primaryShapes.map(renderShape)}</g>

          {/* 5. Vectors (force, reaction, velocity, moment, distributed loads) */}
          <g data-layer="vectors">
            {vectorGeoms.map((vg) => {
              const v = vg.vector;
              const color = vectorColor(v.role);
              const marker = vectorMarkerEnd(v.role, defIds);
              if (vg.kind === "moment") {
                return (
                  <path
                    key={v.id}
                    data-vector-id={v.id}
                    d={vg.moment.pathD}
                    fill="none"
                    stroke={color}
                    strokeWidth={1.85}
                    markerEnd={marker}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              }
              if (vg.kind === "distributed" && vg.comb) {
                return (
                  <g key={v.id} data-vector-id={v.id}>
                    <path d={vg.comb.envelopePath} fill={color} fillOpacity={0.14} stroke="none" />
                    <path d={vg.comb.topRailPath} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                    {vg.comb.arrows.map((a, idx) => (
                      <line
                        key={idx}
                        x1={a.from[0]}
                        y1={a.from[1]}
                        x2={a.to[0]}
                        y2={a.to[1]}
                        stroke={color}
                        strokeWidth={1.4}
                        markerEnd={marker}
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  </g>
                );
              }
              if (vg.kind === "arrow") {
                return (
                  <line
                    key={v.id}
                    data-vector-id={v.id}
                    x1={vg.start[0]}
                    y1={vg.start[1]}
                    x2={vg.end[0]}
                    y2={vg.end[1]}
                    stroke={color}
                    strokeWidth={2}
                    strokeLinecap="round"
                    markerEnd={marker}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              }
              return null;
            })}
          </g>

          {/* 6. Dimensions */}
          <DimensionLayer dimensions={scene.dimensions ?? []} projector={projector} defIds={defIds} zoomK={transform.k} />

          {/* 7. Markers (counter-scaled constant screen-pixel engineering glyphs) */}
          <g data-layer="markers">
            {(scene.markers ?? []).map((m) => {
              const [sx, sy] = projector.toScreen(m.at);
              return (
                <g key={m.id} data-marker-id={m.id} transform={`translate(${sx}, ${sy}) scale(${invK})`}>
                  <EngineeringGlyph glyph={m.glyph} angle={m.angle} highlighted={hoveredId === m.id} />
                </g>
              );
            })}
          </g>

          {/* 8. Annotations & Anti-Collision Solved Labels */}
          <g data-layer="annotations">
            {placedLabels.map((lbl) => (
              <g key={lbl.id} data-label-id={lbl.id}>
                {lbl.needsLeader && (
                  <line
                    x1={lbl.anchorX}
                    y1={lbl.anchorY}
                    x2={lbl.leaderEnd[0]}
                    y2={lbl.leaderEnd[1]}
                    stroke="var(--eng-muted)"
                    strokeOpacity={0.7}
                    strokeWidth={1}
                    markerStart={`url(#${defIds.arrowLeader})`}
                    vectorEffect="non-scaling-stroke"
                  />
                )}
                <g transform={`translate(${lbl.x}, ${lbl.y}) scale(${invK})`}>
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    className={`eng-label ${lbl.tone === "muted" ? "eng-label-muted" : ""}`}
                  >
                    {lbl.text}
                  </text>
                </g>
              </g>
            ))}
          </g>

          {/* 9. Interaction layer (hover snap reticle) */}
          <g data-layer="interaction" pointerEvents="none">
            {hoveredSnap && (
              <g transform={`translate(${hoveredSnap.x}, ${hoveredSnap.y}) scale(${invK})`}>
                <circle cx={0} cy={0} r={9} fill="none" stroke="var(--eng-amber)" strokeWidth={1.3} strokeDasharray="3 2" />
                <line x1={-13} y1={0} x2={-5} y2={0} stroke="var(--eng-amber)" strokeWidth={1} />
                <line x1={5} y1={0} x2={13} y2={0} stroke="var(--eng-amber)" strokeWidth={1} />
                <line x1={0} y1={-13} x2={0} y2={-5} stroke="var(--eng-amber)" strokeWidth={1} />
                <line x1={0} y1={5} x2={0} y2={13} stroke="var(--eng-amber)" strokeWidth={1} />
              </g>
            )}
          </g>
        </g>
      </svg>
    </div>
  );
});
