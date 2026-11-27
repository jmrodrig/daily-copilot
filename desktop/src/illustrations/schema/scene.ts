/**
 * Shared `IllustrationScene` (SceneSpec) contract mirroring `backend/illustrations.py`.
 *
 * World coordinates are right-handed Cartesian: +X right, +Y up, in the scene's physical `units`.
 * - `rect`: `x`, `y` is the lower-left corner in world space; `width`, `height` extend in +X, +Y.
 * - `arc`: `startAngle`, `endAngle` are degrees counter-clockwise (CCW) from +X.
 */

export type Point2D = [number, number];
export type IllustrationUnits = "mm" | "cm" | "m" | "in" | "ft" | "";
export type IllustrationAspect = "isotropic" | "free";
export type ShapeRole = "reference" | "primary" | "section" | "envelope" | "hidden" | "construction";
export type HatchPattern = "none" | "steel" | "aluminum" | "composite" | "timber" | "concrete" | "fluid";
export type LabelAnchor = "auto" | "top" | "bottom" | "left" | "right";
export type MarkerGlyph =
  | "cg"
  | "cb"
  | "cf"
  | "pin"
  | "roller"
  | "fixed"
  | "pivot"
  | "dot"
  | "section-cut"
  | "weld";
export type VectorRole = "force" | "reaction" | "velocity" | "moment";
export type DimensionKind = "linear" | "aligned" | "angular" | "radius" | "diameter";
export type ReadoutTone = "neutral" | "accent" | "info" | "warn";

export interface IllustrationBounds {
  x: [number, number];
  y: [number, number];
}

export interface IllustrationExaggeration {
  defaultFactor?: number;
  pivot?: Point2D;
  label?: string;
}

export interface IllustrationDatum {
  id: string;
  orientation: "horizontal" | "vertical";
  value: number;
  label?: string;
  style?: "dashed" | "centerline" | "solid";
  fillBelow?: {
    color?: string;
    opacityTop?: number;
    opacityBottom?: number;
  };
}

interface ShapeBase {
  id: string;
  role: ShapeRole;
  stroke?: string;
  fill?: string;
  label?: string;
  tooltip?: string;
}

export interface PathShape extends ShapeBase {
  kind: "polygon" | "polyline" | "spline";
  points: Point2D[];
  exaggeratedPoints?: Point2D[];
  hatch?: HatchPattern;
}

export interface RectShape extends ShapeBase {
  kind: "rect";
  x: number;
  y: number;
  width: number;
  height: number;
  rx?: number;
  hatch?: HatchPattern;
}

export interface CircleShape extends ShapeBase {
  kind: "circle";
  cx: number;
  cy: number;
  r: number;
  hatch?: HatchPattern;
}

export interface ArcShape extends ShapeBase {
  kind: "arc";
  cx: number;
  cy: number;
  r: number;
  startAngle: number; // degrees CCW from +X
  endAngle: number; // degrees CCW from +X
}

export type IllustrationShape = PathShape | RectShape | CircleShape | ArcShape;

export interface IllustrationMarker {
  id: string;
  glyph: MarkerGlyph;
  at: Point2D;
  angle?: number;
  label?: string;
  anchor?: LabelAnchor;
  priority?: number;
  meta?: Record<string, string | number>;
}

export interface DistributedLoadSpec {
  toOrigin: Point2D;
  toDelta?: Point2D;
  count?: number;
}

export interface IllustrationVector {
  id: string;
  origin: Point2D;
  delta?: Point2D;
  role: VectorRole;
  label?: string;
  radius?: number;
  ccw?: boolean;
  distributed?: DistributedLoadSpec;
}

export interface IllustrationDimension {
  id: string;
  kind: DimensionKind;
  from: Point2D;
  to: Point2D;
  center?: Point2D;
  offsetPx?: number;
  label: string;
}

export interface IllustrationAnnotation {
  id: string;
  at: Point2D;
  text: string;
  anchor?: LabelAnchor;
  leader?: boolean;
}

export interface IllustrationReadout {
  label: string;
  value: string;
  tone?: ReadoutTone;
}

export interface IllustrationLayout {
  /** Width as percentage of the note text column (25–400; 100 is default and omitted). */
  width?: number;
  /** Custom inline stage height in pixels (180–900). */
  height?: number;
  /** Whether header & footer chrome are visible inline in a note. */
  showChrome?: boolean;
}

export interface IllustrationScene {
  id: string;
  title: string;
  subtitle?: string;
  units: IllustrationUnits;
  aspect: IllustrationAspect;
  grid?: boolean;
  bounds?: IllustrationBounds;
  exaggeration?: IllustrationExaggeration;
  datums?: IllustrationDatum[];
  shapes: IllustrationShape[];
  markers?: IllustrationMarker[];
  vectors?: IllustrationVector[];
  dimensions?: IllustrationDimension[];
  annotations?: IllustrationAnnotation[];
  readouts?: IllustrationReadout[];
  layout?: IllustrationLayout;
}

export type ParseSceneResult =
  | { ok: true; scene: IllustrationScene }
  | { ok: false; error: string };

const UNITS_SET = new Set<string>(["mm", "cm", "m", "in", "ft", ""]);
const ASPECT_SET = new Set<string>(["isotropic", "free"]);
const ROLE_SET = new Set<string>(["reference", "primary", "section", "envelope", "hidden", "construction"]);
const HATCH_SET = new Set<string>(["none", "steel", "aluminum", "composite", "timber", "concrete", "fluid"]);
const ANCHOR_SET = new Set<string>(["auto", "top", "bottom", "left", "right"]);
const GLYPH_SET = new Set<string>(["cg", "cb", "cf", "pin", "roller", "fixed", "pivot", "dot", "section-cut", "weld"]);
const VECTOR_ROLE_SET = new Set<string>(["force", "reaction", "velocity", "moment"]);
const DIM_KIND_SET = new Set<string>(["linear", "aligned", "angular", "radius", "diameter"]);
const TONE_SET = new Set<string>(["neutral", "accent", "info", "warn"]);
const DATUM_STYLE_SET = new Set<string>(["dashed", "centerline", "solid"]);

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function parsePoint(v: unknown): Point2D | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  if (!isFiniteNum(v[0]) || !isFiniteNum(v[1])) return null;
  return [v[0], v[1]];
}

function parsePointList(v: unknown): Point2D[] | null {
  if (!Array.isArray(v)) return null;
  const out: Point2D[] = [];
  for (const item of v) {
    const pt = parsePoint(item);
    if (!pt) return null;
    out.push(pt);
  }
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function optString(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function optAnchor(v: unknown): LabelAnchor | undefined {
  return typeof v === "string" && ANCHOR_SET.has(v) ? (v as LabelAnchor) : undefined;
}

/**
 * Defensive parser & validator for `IllustrationScene` JSON (either raw string or parsed object).
 * Keeps alignment with `backend/illustrations.py`: `units` defaults to `""`, `aspect` defaults to `"isotropic"`.
 */
export function parseIllustrationScene(input: string | unknown): ParseSceneResult {
  let raw: unknown = input;
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return { ok: false, error: "Empty illustration block." };
    try {
      raw = JSON.parse(trimmed);
    } catch (err) {
      return { ok: false, error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  if (!isRecord(raw)) {
    return { ok: false, error: "Illustration scene must be a JSON object." };
  }

  if (typeof raw.id !== "string" || !raw.id.trim()) {
    return { ok: false, error: 'Missing required non-empty "id".' };
  }
  if (typeof raw.title !== "string") {
    return { ok: false, error: 'Missing required string "title".' };
  }
  if (!Array.isArray(raw.shapes)) {
    return { ok: false, error: 'Missing required array "shapes".' };
  }

  const unitsRaw = raw.units === undefined ? "" : raw.units;
  if (typeof unitsRaw !== "string" || !UNITS_SET.has(unitsRaw)) {
    return { ok: false, error: `Invalid "units": ${String(unitsRaw)}.` };
  }
  const aspectRaw = raw.aspect === undefined ? "isotropic" : raw.aspect;
  if (typeof aspectRaw !== "string" || !ASPECT_SET.has(aspectRaw)) {
    return { ok: false, error: `Invalid "aspect": ${String(aspectRaw)}.` };
  }

  let bounds: IllustrationBounds | undefined;
  if (raw.bounds !== undefined && raw.bounds !== null) {
    if (!isRecord(raw.bounds)) return { ok: false, error: '"bounds" must be an object with x and y ranges.' };
    const bx = parsePoint(raw.bounds.x);
    const by = parsePoint(raw.bounds.y);
    if (!bx || !by || bx[0] >= bx[1] || by[0] >= by[1]) {
      return { ok: false, error: '"bounds" x and y must be [min, max] with min < max.' };
    }
    bounds = { x: bx, y: by };
  }

  let exaggeration: IllustrationExaggeration | undefined;
  if (raw.exaggeration !== undefined && raw.exaggeration !== null) {
    if (!isRecord(raw.exaggeration)) return { ok: false, error: '"exaggeration" must be an object.' };
    const df = raw.exaggeration.defaultFactor;
    if (df !== undefined && (!isFiniteNum(df) || df <= 0)) {
      return { ok: false, error: '"exaggeration.defaultFactor" must be a positive number.' };
    }
    const pv = raw.exaggeration.pivot !== undefined ? parsePoint(raw.exaggeration.pivot) : undefined;
    if (raw.exaggeration.pivot !== undefined && !pv) {
      return { ok: false, error: '"exaggeration.pivot" must be [x, y].' };
    }
    exaggeration = {
      ...(df !== undefined && { defaultFactor: df }),
      ...(pv && { pivot: pv }),
      ...(typeof raw.exaggeration.label === "string" && { label: raw.exaggeration.label }),
    };
  }

  // Shapes
  const shapes: IllustrationShape[] = [];
  const shapeIds = new Set<string>();
  for (let i = 0; i < raw.shapes.length; i++) {
    const s = raw.shapes[i];
    if (!isRecord(s)) return { ok: false, error: `Shape at index ${i} must be an object.` };
    const id = typeof s.id === "string" && s.id.trim() ? s.id : `shape-${i}`;
    if (shapeIds.has(id)) return { ok: false, error: `Duplicate shape id "${id}".` };
    shapeIds.add(id);

    const role = s.role;
    if (typeof role !== "string" || !ROLE_SET.has(role)) {
      return { ok: false, error: `Shape "${id}" has invalid role "${String(role)}".` };
    }
    const base: ShapeBase = {
      id,
      role: role as ShapeRole,
      ...(optString(s.stroke) !== undefined && { stroke: s.stroke as string }),
      ...(optString(s.fill) !== undefined && { fill: s.fill as string }),
      ...(optString(s.label) !== undefined && { label: s.label as string }),
      ...(optString(s.tooltip) !== undefined && { tooltip: s.tooltip as string }),
    };
    const hatchRaw = s.hatch;
    const hatch =
      hatchRaw !== undefined
        ? typeof hatchRaw === "string" && HATCH_SET.has(hatchRaw)
          ? (hatchRaw as HatchPattern)
          : null
        : undefined;
    if (hatch === null) return { ok: false, error: `Shape "${id}" has invalid hatch "${String(hatchRaw)}".` };

    if (s.kind === "polygon" || s.kind === "polyline" || s.kind === "spline") {
      const pts = parsePointList(s.points);
      const minPts = s.kind === "polygon" ? 3 : 2;
      if (!pts || pts.length < minPts) {
        return { ok: false, error: `Shape "${id}" (${s.kind}) needs at least ${minPts} valid [x, y] points.` };
      }
      let exPts: Point2D[] | undefined;
      if (s.exaggeratedPoints !== undefined && s.exaggeratedPoints !== null) {
        const parsedEx = parsePointList(s.exaggeratedPoints);
        if (!parsedEx || parsedEx.length !== pts.length) {
          return { ok: false, error: `Shape "${id}" exaggeratedPoints must match points length.` };
        }
        exPts = parsedEx;
      }
      shapes.push({
        ...base,
        kind: s.kind,
        points: pts,
        ...(exPts && { exaggeratedPoints: exPts }),
        ...(hatch !== undefined && { hatch }),
      });
    } else if (s.kind === "rect") {
      if (!isFiniteNum(s.x) || !isFiniteNum(s.y) || !isFiniteNum(s.width) || !isFiniteNum(s.height) || s.width <= 0 || s.height <= 0) {
        return { ok: false, error: `Rect "${id}" requires finite x, y and positive width, height.` };
      }
      const rx = s.rx !== undefined ? (isFiniteNum(s.rx) && s.rx >= 0 ? s.rx : null) : undefined;
      if (rx === null) return { ok: false, error: `Rect "${id}" rx must be >= 0.` };
      shapes.push({
        ...base,
        kind: "rect",
        x: s.x,
        y: s.y,
        width: s.width,
        height: s.height,
        ...(rx !== undefined && { rx }),
        ...(hatch !== undefined && { hatch }),
      });
    } else if (s.kind === "circle") {
      if (!isFiniteNum(s.cx) || !isFiniteNum(s.cy) || !isFiniteNum(s.r) || s.r <= 0) {
        return { ok: false, error: `Circle "${id}" requires finite cx, cy and positive r.` };
      }
      shapes.push({
        ...base,
        kind: "circle",
        cx: s.cx,
        cy: s.cy,
        r: s.r,
        ...(hatch !== undefined && { hatch }),
      });
    } else if (s.kind === "arc") {
      if (
        !isFiniteNum(s.cx) ||
        !isFiniteNum(s.cy) ||
        !isFiniteNum(s.r) ||
        s.r <= 0 ||
        !isFiniteNum(s.startAngle) ||
        !isFiniteNum(s.endAngle)
      ) {
        return { ok: false, error: `Arc "${id}" requires finite cx, cy, startAngle, endAngle and positive r.` };
      }
      shapes.push({
        ...base,
        kind: "arc",
        cx: s.cx,
        cy: s.cy,
        r: s.r,
        startAngle: s.startAngle,
        endAngle: s.endAngle,
      });
    } else {
      return { ok: false, error: `Shape "${id}" has unsupported kind "${String(s.kind)}".` };
    }
  }

  // Datums
  let datums: IllustrationDatum[] | undefined;
  if (Array.isArray(raw.datums)) {
    datums = [];
    for (let i = 0; i < raw.datums.length; i++) {
      const d = raw.datums[i];
      if (!isRecord(d) || (d.orientation !== "horizontal" && d.orientation !== "vertical") || !isFiniteNum(d.value)) {
        return { ok: false, error: `Invalid datum at index ${i}.` };
      }
      const style = d.style !== undefined && typeof d.style === "string" && DATUM_STYLE_SET.has(d.style)
        ? (d.style as "dashed" | "centerline" | "solid")
        : undefined;
      let fillBelow: IllustrationDatum["fillBelow"];
      if (isRecord(d.fillBelow)) {
        fillBelow = {
          ...(optString(d.fillBelow.color) && { color: d.fillBelow.color as string }),
          ...(isFiniteNum(d.fillBelow.opacityTop) && { opacityTop: Math.min(1, Math.max(0, d.fillBelow.opacityTop)) }),
          ...(isFiniteNum(d.fillBelow.opacityBottom) && { opacityBottom: Math.min(1, Math.max(0, d.fillBelow.opacityBottom)) }),
        };
      }
      datums.push({
        id: typeof d.id === "string" && d.id ? d.id : `datum-${i}`,
        orientation: d.orientation,
        value: d.value,
        ...(optString(d.label) !== undefined && { label: d.label as string }),
        ...(style && { style }),
        ...(fillBelow && { fillBelow }),
      });
    }
  }

  // Markers
  let markers: IllustrationMarker[] | undefined;
  if (Array.isArray(raw.markers)) {
    markers = [];
    for (let i = 0; i < raw.markers.length; i++) {
      const m = raw.markers[i];
      if (!isRecord(m) || typeof m.glyph !== "string" || !GLYPH_SET.has(m.glyph)) {
        return { ok: false, error: `Invalid marker glyph at index ${i}.` };
      }
      const at = parsePoint(m.at);
      if (!at) return { ok: false, error: `Marker at index ${i} needs valid [x, y] "at".` };
      let meta: Record<string, string | number> | undefined;
      if (isRecord(m.meta)) {
        meta = {};
        for (const [k, v] of Object.entries(m.meta)) {
          if (typeof v === "string" || isFiniteNum(v)) meta[k] = v;
        }
      }
      markers.push({
        id: typeof m.id === "string" && m.id ? m.id : `marker-${i}`,
        glyph: m.glyph as MarkerGlyph,
        at,
        ...(isFiniteNum(m.angle) && { angle: m.angle }),
        ...(optString(m.label) !== undefined && { label: m.label as string }),
        ...(optAnchor(m.anchor) && { anchor: optAnchor(m.anchor) }),
        ...(isFiniteNum(m.priority) && { priority: m.priority }),
        ...(meta && Object.keys(meta).length > 0 && { meta }),
      });
    }
  }

  // Vectors
  let vectors: IllustrationVector[] | undefined;
  if (Array.isArray(raw.vectors)) {
    vectors = [];
    for (let i = 0; i < raw.vectors.length; i++) {
      const v = raw.vectors[i];
      if (!isRecord(v) || typeof v.role !== "string" || !VECTOR_ROLE_SET.has(v.role)) {
        return { ok: false, error: `Invalid vector at index ${i}.` };
      }
      const origin = parsePoint(v.origin);
      if (!origin) return { ok: false, error: `Vector at index ${i} needs valid "origin".` };
      const delta = v.delta !== undefined && v.delta !== null ? parsePoint(v.delta) : undefined;
      if (v.role !== "moment" && !delta) {
        return { ok: false, error: `Vector "${String(v.id ?? i)}" (${v.role}) requires "delta".` };
      }
      let distributed: DistributedLoadSpec | undefined;
      if (isRecord(v.distributed)) {
        const toOrigin = parsePoint(v.distributed.toOrigin);
        if (!toOrigin) return { ok: false, error: `Distributed load on vector "${String(v.id ?? i)}" needs "toOrigin".` };
        const toDelta = v.distributed.toDelta !== undefined ? parsePoint(v.distributed.toDelta) ?? undefined : undefined;
        const count = isFiniteNum(v.distributed.count) && v.distributed.count >= 2 ? Math.round(v.distributed.count) : undefined;
        distributed = { toOrigin, ...(toDelta && { toDelta }), ...(count !== undefined && { count }) };
      }
      vectors.push({
        id: typeof v.id === "string" && v.id ? v.id : `vector-${i}`,
        origin,
        ...(delta && { delta }),
        role: v.role as VectorRole,
        ...(optString(v.label) !== undefined && { label: v.label as string }),
        ...(isFiniteNum(v.radius) && v.radius > 0 && { radius: v.radius }),
        ...(typeof v.ccw === "boolean" && { ccw: v.ccw }),
        ...(distributed && { distributed }),
      });
    }
  }

  // Dimensions
  let dimensions: IllustrationDimension[] | undefined;
  if (Array.isArray(raw.dimensions)) {
    dimensions = [];
    for (let i = 0; i < raw.dimensions.length; i++) {
      const d = raw.dimensions[i];
      if (!isRecord(d) || typeof d.kind !== "string" || !DIM_KIND_SET.has(d.kind) || typeof d.label !== "string") {
        return { ok: false, error: `Invalid dimension at index ${i}.` };
      }
      const from = parsePoint(d.from);
      const to = parsePoint(d.to);
      if (!from || !to) return { ok: false, error: `Dimension at index ${i} needs valid "from" and "to".` };
      const center = d.center !== undefined && d.center !== null ? parsePoint(d.center) : undefined;
      if (d.kind === "angular" && !center) {
        return { ok: false, error: `Angular dimension "${String(d.id ?? i)}" requires "center".` };
      }
      dimensions.push({
        id: typeof d.id === "string" && d.id ? d.id : `dim-${i}`,
        kind: d.kind as DimensionKind,
        from,
        to,
        ...(center && { center }),
        ...(isFiniteNum(d.offsetPx) && { offsetPx: d.offsetPx }),
        label: d.label,
      });
    }
  }

  // Annotations
  let annotations: IllustrationAnnotation[] | undefined;
  if (Array.isArray(raw.annotations)) {
    annotations = [];
    for (let i = 0; i < raw.annotations.length; i++) {
      const a = raw.annotations[i];
      if (!isRecord(a) || typeof a.text !== "string") {
        return { ok: false, error: `Invalid annotation at index ${i}.` };
      }
      const at = parsePoint(a.at);
      if (!at) return { ok: false, error: `Annotation at index ${i} needs valid "at".` };
      annotations.push({
        id: typeof a.id === "string" && a.id ? a.id : `ann-${i}`,
        at,
        text: a.text,
        ...(optAnchor(a.anchor) && { anchor: optAnchor(a.anchor) }),
        ...(typeof a.leader === "boolean" && { leader: a.leader }),
      });
    }
  }

  // Readouts
  let readouts: IllustrationReadout[] | undefined;
  if (Array.isArray(raw.readouts)) {
    readouts = [];
    for (let i = 0; i < raw.readouts.length; i++) {
      const r = raw.readouts[i];
      if (!isRecord(r) || typeof r.label !== "string" || typeof r.value !== "string") {
        return { ok: false, error: `Invalid readout at index ${i}.` };
      }
      const tone = r.tone !== undefined ? (typeof r.tone === "string" && TONE_SET.has(r.tone) ? (r.tone as ReadoutTone) : null) : undefined;
      if (tone === null) return { ok: false, error: `Readout "${r.label}" has invalid tone "${String(r.tone)}".` };
      readouts.push({
        label: r.label,
        value: r.value,
        ...(tone && { tone }),
      });
    }
  }

  // Layout (note-specific width, height, and inline chrome visibility)
  let layout: IllustrationLayout | undefined;
  if (isRecord(raw.layout)) {
    const rawW = raw.layout.width;
    const width =
      isFiniteNum(rawW) && Number.isInteger(rawW) && rawW >= 1 && rawW <= 400 && rawW !== 100
        ? rawW
        : undefined;
    const rawH = raw.layout.height;
    const height = isFiniteNum(rawH) ? Math.round(Math.min(900, Math.max(180, rawH))) : undefined;
    const showChrome = typeof raw.layout.showChrome === "boolean" ? raw.layout.showChrome : undefined;
    if (width !== undefined || height !== undefined || showChrome !== undefined) {
      layout = {
        ...(width !== undefined && { width }),
        ...(height !== undefined && { height }),
        ...(showChrome !== undefined && { showChrome }),
      };
    }
  }

  const scene: IllustrationScene = {
    id: raw.id.trim(),
    title: raw.title,
    ...(optString(raw.subtitle) !== undefined && { subtitle: raw.subtitle as string }),
    units: unitsRaw as IllustrationUnits,
    aspect: aspectRaw as IllustrationAspect,
    ...(typeof raw.grid === "boolean" && { grid: raw.grid }),
    ...(bounds && { bounds }),
    ...(exaggeration && { exaggeration }),
    ...(datums && datums.length > 0 && { datums }),
    shapes,
    ...(markers && markers.length > 0 && { markers }),
    ...(vectors && vectors.length > 0 && { vectors }),
    ...(dimensions && dimensions.length > 0 && { dimensions }),
    ...(annotations && annotations.length > 0 && { annotations }),
    ...(readouts && readouts.length > 0 && { readouts }),
    ...(layout && { layout }),
  };

  return { ok: true, scene };
}

/** Single-line JSON safe for fenced ```illustration markdown blocks (no raw backticks or newlines). */
export function serializeIllustrationScene(scene: IllustrationScene): string {
  return JSON.stringify(scene).replace(/\r?\n/g, " ").replace(/`/g, "\\u0060");
}

/** Pretty-printed fenced ```illustration markdown block for clipboard copy. */
export function formatIllustrationMarkdownBlock(scene: IllustrationScene): string {
  const pretty = JSON.stringify(scene, null, 2).replace(/`/g, "\\u0060");
  return "```illustration\n" + pretty + "\n```";
}

/** Starter engineering illustration inserted via `/illustration` in a note. */
export const STARTER_ILLUSTRATION_SCENE: IllustrationScene = {
  id: "starter-simply-supported-beam",
  title: "Simply Supported Steel Beam",
  subtitle: "4.0 m span · 12 kN point load at x = 1.5 m",
  units: "m",
  aspect: "free",
  grid: true,
  exaggeration: {
    defaultFactor: 40,
    pivot: [0, 0],
    label: "Deflection",
  },
  shapes: [
    {
      id: "beam-body",
      kind: "rect",
      x: 0,
      y: -0.1,
      width: 4,
      height: 0.2,
      role: "section",
      hatch: "steel",
      label: "IPE 200 (S355)",
      tooltip: "Steel I-section, Ix = 1943 cm⁴",
    },
    {
      id: "neutral-axis",
      kind: "spline",
      points: [
        [0, 0],
        [0.75, 0],
        [1.5, 0],
        [2.75, 0],
        [4, 0],
      ],
      exaggeratedPoints: [
        [0, 0],
        [0.75, -0.0046],
        [1.5, -0.0068],
        [2.75, -0.0044],
        [4, 0],
      ],
      role: "primary",
      label: "Elastic curve",
      tooltip: "Peak deflection δ = 6.8 mm",
    },
  ],
  markers: [
    {
      id: "sup-a",
      glyph: "pin",
      at: [0, -0.1],
      label: "Pin A",
      anchor: "bottom",
      priority: 10,
      meta: { Rx: "0 kN", Ry: "7.5 kN" },
    },
    {
      id: "sup-b",
      glyph: "roller",
      at: [4, -0.1],
      label: "Roller B",
      anchor: "bottom",
      priority: 10,
      meta: { Ry: "4.5 kN" },
    },
  ],
  vectors: [
    {
      id: "load-p",
      origin: [1.5, 0.72],
      delta: [0, -0.6],
      role: "force",
      label: "P = 12 kN",
    },
    {
      id: "react-a",
      origin: [0, -0.78],
      delta: [0, 0.52],
      role: "reaction",
      label: "RA = 7.5 kN",
    },
    {
      id: "react-b",
      origin: [4, -0.66],
      delta: [0, 0.4],
      role: "reaction",
      label: "RB = 4.5 kN",
    },
  ],
  dimensions: [
    { id: "dim-span", kind: "linear", from: [0, -0.1], to: [4, -0.1], offsetPx: -56, label: "4.00 m" },
    { id: "dim-a", kind: "linear", from: [0, 0.1], to: [1.5, 0.1], offsetPx: 32, label: "1.50 m" },
  ],
  readouts: [
    { label: "RA", value: "7.50 kN", tone: "info" },
    { label: "RB", value: "4.50 kN", tone: "info" },
    { label: "Mmax", value: "11.25 kNm", tone: "accent" },
    { label: "δmax", value: "6.8 mm", tone: "neutral" },
  ],
};
