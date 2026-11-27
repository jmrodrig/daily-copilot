import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";

import { svgElementToImage } from "../illustrations/export/exportIllustration";
import { parseIllustrationScene, type IllustrationScene } from "../illustrations/schema/scene";
import {
  drawStrokes,
  frameBounds,
  loadPdf,
  selectionBox,
  strokesByPage,
  type Box,
  type Comment,
  type MediaMarkup,
  type Stroke,
} from "./markupCore";

/**
 * A whiteboard, saved as JSON: in a note's body (a `type: whiteboard` note) or in a ```whiteboard fenced block in an
 * ordinary note. Its markup is the lightbox's (see markupCore), in world units, drawn over its floating elements:
 * images, PDF pages, and crisp vector technical illustrations pinned on the canvas, stacked by `z` (higher is in front).
 *
 *   {"grid": true, "elements": [{"id": "…", "kind": "pdf", "src": "/api/notes/image/…", "page": 0, "x": 0, …}],
 *    "markup": {"strokes": [], "comments": []}, "lockedLayers": [{"id": "…", "name": "Locked Layer 1", "elements": [], "strokes": []}]}
 *
 * Locked layers hold strokes and elements set into the background: drawn behind the rest, and out of reach of the
 * tools till they're unlocked.
 */
type FloatingElementBase = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  /** How far it's turned about its center, in radians (clockwise on screen). */
  angle?: number;
};

export type FloatingElement =
  | (FloatingElementBase & { kind: "image"; src: string })
  | (FloatingElementBase & { kind: "pdf"; src: string; page?: number })
  | (FloatingElementBase & { kind: "illustration"; scene: IllustrationScene });

/** Strokes and floating elements locked into the board's background, together. */
export type LockedLayer = { id: string; name: string; elements: FloatingElement[]; strokes: Stroke[] };

export type WhiteboardLayout = {
  /** Width as percentage of the note text column (25–400; 100 is default and omitted). */
  width?: number;
  /** Custom embedded frame height in pixels (200–960). */
  height?: number;
};

export const DEFAULT_WHITEBOARD_HEIGHT = 520;
export const MIN_WHITEBOARD_HEIGHT = 200;
export const MAX_WHITEBOARD_HEIGHT = 960;

export type WhiteboardState = {
  grid: boolean;
  elements: FloatingElement[];
  markup: MediaMarkup;
  lockedLayers?: LockedLayer[];
  layout?: WhiteboardLayout;
};

/** A whiteboard as it's edited: its markup's strokes and comments unpacked. */
export type WhiteboardDoc = {
  grid: boolean;
  elements: FloatingElement[];
  strokes: Stroke[];
  comments: Comment[];
  lockedLayers?: LockedLayer[];
  layout?: WhiteboardLayout;
};

export const EMPTY_WHITEBOARD: WhiteboardState = { grid: true, elements: [], markup: { strokes: [], comments: [] } };

const finite = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

function parseLayout(raw: unknown): WhiteboardLayout | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const next: WhiteboardLayout = {};
  if (typeof obj.width === "number" && Number.isFinite(obj.width)) {
    const w = Math.round(Math.min(400, Math.max(25, obj.width)));
    if (w !== 100) next.width = w;
  }
  if (typeof obj.height === "number" && Number.isFinite(obj.height)) {
    next.height = Math.round(Math.min(MAX_WHITEBOARD_HEIGHT, Math.max(MIN_WHITEBOARD_HEIGHT, obj.height)));
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

/** A whiteboard's JSON as a doc to edit. Anything unreadable is dropped rather than failing the whole board: a blank
 * or broken payload is an empty board. */
export function parseWhiteboard(json: string): WhiteboardDoc {
  let raw: Partial<WhiteboardState> | null = null;
  try {
    raw = json.trim() ? (JSON.parse(json) as Partial<WhiteboardState>) : null;
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object") raw = {};
  const elements = parseElements(raw.elements, "element");
  const markup = raw.markup && typeof raw.markup === "object" ? raw.markup : { strokes: [], comments: [] };
  const strokes = parseStrokes(markup.strokes);
  const comments = (Array.isArray(markup.comments) ? markup.comments : [])
    .filter((c): c is Comment => !!c && typeof c === "object" && typeof c.id === "string" && typeof c.text === "string")
    .map((c) => ({ id: c.id, text: c.text, x: finite(c.x, 0), y: finite(c.y, 0), page: 0, isExpanded: false }));
  const lockedLayers = (Array.isArray(raw.lockedLayers) ? raw.lockedLayers : [])
    .filter((l): l is LockedLayer => !!l && typeof l === "object")
    .map((l, i) => ({
      id: typeof l.id === "string" && l.id ? l.id : `layer-${i}`,
      name: typeof l.name === "string" && l.name ? l.name : `Locked Layer ${i + 1}`,
      elements: parseElements(l.elements, `layer-${i}-element`),
      strokes: parseStrokes(l.strokes),
    }))
    .filter((l) => l.elements.length || l.strokes.length);
  const layout = parseLayout(raw.layout);
  return {
    grid: raw.grid !== false,
    elements,
    strokes,
    comments,
    ...(lockedLayers.length > 0 && { lockedLayers }),
    ...(layout && { layout }),
  };
}

/** The floating elements read from a payload, stacked back to front; one without an id gets one from `fallbackId`. */
function parseElements(value: unknown, fallbackId: string): FloatingElement[] {
  const out: FloatingElement[] = [];
  const rawList = Array.isArray(value) ? value : [];
  for (let i = 0; i < rawList.length; i++) {
    const e = rawList[i] as Record<string, unknown> | null;
    if (!e || typeof e !== "object") continue;
    const base: FloatingElementBase = {
      id: typeof e.id === "string" && e.id ? e.id : `${fallbackId}-${i}`,
      x: finite(e.x, 0),
      y: finite(e.y, 0),
      w: Math.max(1, finite(e.w, 320)),
      h: Math.max(1, finite(e.h, 240)),
      z: finite(e.z, i),
      ...(finite(e.angle, 0) ? { angle: finite(e.angle, 0) } : {}),
    };
    if (e.kind === "image" && typeof e.src === "string") {
      out.push({ ...base, kind: "image", src: e.src });
    } else if (e.kind === "pdf" && typeof e.src === "string") {
      out.push({ ...base, kind: "pdf", src: e.src, page: Math.max(0, Math.floor(finite(e.page, 0))) });
    } else if (e.kind === "illustration") {
      const parsed = parseIllustrationScene(e.scene);
      if (parsed.ok) {
        out.push({ ...base, kind: "illustration", scene: parsed.scene });
      }
    }
  }
  return normalizeZ(out);
}

/** The drawable strokes read from a payload (erasers' and pages dropped). */
function parseStrokes(value: unknown): Stroke[] {
  return [...strokesByPage({ strokes: Array.isArray(value) ? value.filter(isStroke) : [], comments: [] }).values()].flat();
}

/** Whether something read from a payload is drawable as a stroke. */
function isStroke(value: unknown): value is MediaMarkup["strokes"][number] {
  const s = value as Stroke | null;
  return (
    !!s &&
    typeof s === "object" &&
    typeof s.type === "string" &&
    typeof s.color === "string" &&
    Array.isArray(s.points) &&
    s.points.length > 0 &&
    s.points.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.width))
  );
}

/** Numbers rounded to hundredths of a unit for whiteboard ink & frames (preserving exact precision inside `scene`). */
const round2 = (n: number) => Math.round(n * 100) / 100;

function roundStroke(s: Stroke): Stroke {
  return {
    ...s,
    ...(s.angle !== undefined ? { angle: round2(s.angle) } : {}),
    points: s.points.map((p) => ({
      x: round2(p.x),
      y: round2(p.y),
      width: round2(p.width),
      ...(p.pressure !== undefined ? { pressure: round2(p.pressure) } : {}),
    })),
  };
}

function roundElement(e: FloatingElement): FloatingElement {
  return {
    ...e,
    x: round2(e.x),
    y: round2(e.y),
    w: round2(e.w),
    h: round2(e.h),
    ...(e.angle !== undefined ? { angle: round2(e.angle) } : {}),
  };
}

/** A doc as its JSON: on one line, with no backtick in it, so it can sit in a fenced block. */
export function serializeWhiteboard(doc: WhiteboardDoc): string {
  const layout = parseLayout(doc.layout);
  const state: WhiteboardState = {
    grid: doc.grid,
    elements: normalizeZ(doc.elements).map(roundElement),
    markup: {
      strokes: doc.strokes.map(roundStroke),
      comments: doc.comments.map((c) => ({ ...c, x: round2(c.x), y: round2(c.y), isExpanded: false, page: 0 })),
    },
    ...(!!doc.lockedLayers?.length && {
      lockedLayers: doc.lockedLayers.map((l) => ({
        id: l.id,
        name: l.name,
        elements: normalizeZ(l.elements).map(roundElement),
        strokes: l.strokes.map(roundStroke),
      })),
    }),
    ...(layout && { layout }),
  };
  return JSON.stringify(state).replace(/`/g, "\\u0060");
}

/** The elements back to front, their `z` renumbered 0, 1, 2… in that order. */
export function normalizeZ(elements: FloatingElement[]): FloatingElement[] {
  return [...elements]
    .sort((a, b) => a.z - b.z)
    .map((e, z) => (e.z === z ? e : { ...e, z }));
}

/** The elements with those picked (by id) moved a step forward or back in the stack, each past the next one not
 * picked, or right to the front or back; the picked keep their order among themselves. */
export function restack(elements: FloatingElement[], ids: Set<string>, move: "forward" | "backward" | "front" | "back"): FloatingElement[] {
  let order = normalizeZ(elements);
  const picked = (e: FloatingElement) => ids.has(e.id);
  if (move === "front") order = [...order.filter((e) => !picked(e)), ...order.filter(picked)];
  else if (move === "back") order = [...order.filter(picked), ...order.filter((e) => !picked(e))];
  else if (move === "forward") {
    // From the top down, so a run of picked ones at the front stays there.
    for (let i = order.length - 2; i >= 0; i--) {
      if (picked(order[i]) && !picked(order[i + 1])) [order[i], order[i + 1]] = [order[i + 1], order[i]];
    }
  } else {
    for (let i = 1; i < order.length; i++) {
      if (picked(order[i]) && !picked(order[i - 1])) [order[i], order[i - 1]] = [order[i - 1], order[i]];
    }
  }
  const next = order.map((e, z) => (e.z === z ? e : { ...e, z }));
  return next.every((e, i) => e === elements[i]) && next.length === elements.length ? elements : next;
}

/**
 * PDFs open on whiteboards, shared by every element (and toolbar) showing one: loaded once, and let go a little after
 * the last of them is, so a remount (going fullscreen, say) doesn't load it again.
 */
const pdfDocs = new Map<string, { promise: Promise<PDFDocumentProxy>; task: Promise<PDFDocumentLoadingTask>; users: number; timer?: number }>();
const PDF_RELEASE_DELAY = 10_000;

export function acquirePdf(src: string): { promise: Promise<PDFDocumentProxy>; release: () => void } {
  let entry = pdfDocs.get(src);
  if (!entry) {
    const task = loadPdf(src);
    entry = { task, promise: task.then((loading) => loading.promise), users: 0 };
    // A PDF that failed to load is tried again next time.
    entry.promise.catch(() => pdfDocs.get(src) === entry && pdfDocs.delete(src));
    pdfDocs.set(src, entry);
  }
  const held = entry;
  held.users++;
  window.clearTimeout(held.timer);
  let released = false;
  return {
    promise: held.promise,
    release: () => {
      if (released) return;
      released = true;
      held.users--;
      if (held.users > 0) return;
      held.timer = window.setTimeout(() => {
        if (held.users > 0 || pdfDocs.get(src) !== held) return;
        pdfDocs.delete(src);
        void held.task.then((loading) => loading.destroy()).catch(() => {});
      }, PDF_RELEASE_DELAY);
    },
  };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load image ${src}`));
    img.src = src;
  });
}

/**
 * Rasterize the whiteboard (or a selected subset of strokes & elements) into a crisp PNG `File`
 * (`whiteboard-sketch.png`) so Co-Pilot can inspect the sketch and generate a clean ```illustration SVG.
 */
export async function renderWhiteboardSnapshot(
  doc: WhiteboardDoc,
  options: {
    selection?: { strokes: Stroke[]; elements: FloatingElement[] };
    stageEl?: HTMLElement | null;
    filename?: string;
  } = {},
): Promise<File> {
  const hasSelection =
    !!options.selection && (options.selection.strokes.length > 0 || options.selection.elements.length > 0);
  const locked = hasSelection ? [] : (doc.lockedLayers ?? []);
  const elements: FloatingElement[] = hasSelection
    ? normalizeZ(options.selection!.elements)
    : [...locked.flatMap((l) => normalizeZ(l.elements)), ...normalizeZ(doc.elements)];
  const strokes: Stroke[] = hasSelection
    ? options.selection!.strokes
    : [...locked.flatMap((l) => l.strokes), ...doc.strokes];
  const comments: Comment[] = hasSelection ? [] : doc.comments;

  const boxes: Box[] = [
    ...elements.map(frameBounds),
    ...(strokes.length ? [selectionBox(strokes)] : []),
    ...comments.map((c) => ({ left: c.x - 16, top: c.y - 16, right: c.x + 180, bottom: c.y + 32 })),
  ];

  const bounds: Box = boxes.length
    ? boxes.reduce((a, b) => ({
        left: Math.min(a.left, b.left),
        top: Math.min(a.top, b.top),
        right: Math.max(a.right, b.right),
        bottom: Math.max(a.bottom, b.bottom),
      }))
    : { left: 0, top: 0, right: 640, bottom: 400 };

  const pad = 36;
  const worldW = Math.max(120, bounds.right - bounds.left + pad * 2);
  const worldH = Math.max(90, bounds.bottom - bounds.top + pad * 2);
  const maxSide = 1600;
  const scale = Math.min(2, maxSide / Math.max(worldW, worldH));
  const canvasW = Math.max(1, Math.round(worldW * scale));
  const canvasH = Math.max(1, Math.round(worldH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");

  // Dark blueprint canvas background
  ctx.fillStyle = "#0C1216";
  ctx.fillRect(0, 0, canvasW, canvasH);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-(bounds.left - pad), -(bounds.top - pad));

  // Subtle blueprint grid if enabled
  if (doc.grid) {
    const step = 40;
    const startX = Math.floor((bounds.left - pad) / step) * step;
    const startY = Math.floor((bounds.top - pad) / step) * step;
    ctx.strokeStyle = "rgba(108, 182, 234, 0.12)";
    ctx.lineWidth = 1 / scale;
    ctx.beginPath();
    for (let x = startX; x <= bounds.right + pad; x += step) {
      ctx.moveTo(x, bounds.top - pad);
      ctx.lineTo(x, bounds.bottom + pad);
    }
    for (let y = startY; y <= bounds.bottom + pad; y += step) {
      ctx.moveTo(bounds.left - pad, y);
      ctx.lineTo(bounds.right + pad, y);
    }
    ctx.stroke();
  }

  // Draw floating elements in z-order
  for (const el of elements) {
    ctx.save();
    const cx = el.x + el.w / 2;
    const cy = el.y + el.h / 2;
    if (el.angle) {
      ctx.translate(cx, cy);
      ctx.rotate(el.angle);
      ctx.translate(-cx, -cy);
    }
    try {
      if (el.kind === "image") {
        const img = await loadImage(el.src);
        ctx.drawImage(img, el.x, el.y, el.w, el.h);
      } else if (el.kind === "illustration") {
        const svgEl = options.stageEl?.querySelector<SVGSVGElement>(`[data-board-element="${el.id}"] svg`) ?? null;
        if (svgEl) {
          const img = await svgElementToImage(svgEl, "current");
          ctx.drawImage(img, el.x, el.y, el.w, el.h);
        }
      } else if (el.kind === "pdf") {
        const renderedCanvas = options.stageEl?.querySelector<HTMLCanvasElement>(`[data-board-element="${el.id}"] canvas`) ?? null;
        if (renderedCanvas && renderedCanvas.width > 0 && renderedCanvas.height > 0) {
          ctx.drawImage(renderedCanvas, el.x, el.y, el.w, el.h);
        }
      }
    } catch {
      // Skip unreadable floating asset rather than failing the whole sketch snapshot
    }
    ctx.restore();
  }

  // Draw ink strokes
  drawStrokes(ctx, strokes);

  // Draw pinned comments as readable callout pills
  comments.forEach((c, idx) => {
    const text = c.text.trim();
    if (!text) return;
    ctx.save();
    ctx.beginPath();
    ctx.arc(c.x, c.y, 10, 0, Math.PI * 2);
    ctx.fillStyle = "#F2B544";
    ctx.fill();
    ctx.font = '700 11px "IBM Plex Mono", monospace';
    ctx.fillStyle = "#101820";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(idx + 1), c.x, c.y + 0.5);

    ctx.font = '600 12px "IBM Plex Sans", sans-serif';
    const w = ctx.measureText(text).width + 14;
    ctx.fillStyle = "rgba(19, 27, 33, 0.92)";
    ctx.strokeStyle = "#F2B544";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(c.x + 14, c.y - 12, w, 24, 5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#E8EEF1";
    ctx.textAlign = "left";
    ctx.fillText(text, c.x + 21, c.y + 0.5);
    ctx.restore();
  });

  ctx.restore();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode whiteboard snapshot."))), "image/png");
  });
  return new File([blob], options.filename ?? "whiteboard-sketch.png", { type: "image/png" });
}
