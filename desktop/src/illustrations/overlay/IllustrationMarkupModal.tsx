import { format } from "d3-format";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";

import { message, uploadFile } from "../../lib/api";
import { sendChatTurn } from "../../lib/chat";
import { useSpace } from "../../lib/space";
import {
  distance,
  drawLassoOutline,
  drawSelection,
  drawStrokes,
  ERASER_MIN_REACH,
  HANDLE_CURSORS,
  INKS,
  isEraser,
  isShape,
  isTyping,
  lassoed,
  midpoint,
  newId,
  selectionBox,
  selectionHandle,
  SIZES,
  textFont,
  textSize,
  textWidth,
  touches,
  transformStrokes,
  type Comment,
  type Eraser,
  type Handle,
  type Point,
  type Stroke,
  type TextEntry,
  type Tool,
  type Transform,
} from "../../components/markupCore";
import { CommentPin, MarkupTools, Segment, ToolbarDivider, ToolIcon } from "../../components/markupUi";
import type { IllustrationScene } from "../schema/scene";
import { compositeIllustrationWithMarkup } from "../export/exportIllustration";
import { IllustrationStage, type IllustrationStageHandle } from "../svg/IllustrationStage";

const SURFACE_W = 1120;
const SURFACE_H = 680;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 1.25;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
const coordFmt = format(".4~g");

type View = { zoom: number; x: number; y: number };

/**
 * Fullscreen portal modal layering `markupCore.ts` + `markupUi.tsx` (default Red ink, full tools)
 * over `<IllustrationStage>` so engineers can draw redlines, pin world-space comments, and
 * auto-send a composited revision request directly to Co-Pilot Chat.
 */
export function IllustrationMarkupModal({
  scene,
  exaggerationFactor = 1,
  onClose,
}: {
  scene: IllustrationScene;
  exaggerationFactor?: number;
  onClose: () => void;
}) {
  const { spaceId } = useSpace();
  const stageRef = useRef<HTMLDivElement>(null);
  const illustrationRef = useRef<IllustrationStageHandle>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textInputRef = useRef<HTMLInputElement>(null);

  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;

  // Markup tool state — default Red ink (INKS[0])
  const [tool, setTool] = useState<Tool>("draw");
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const [eraser, setEraser] = useState<Eraser>("lasso-erase");
  const eraserRef = useRef(eraser);
  eraserRef.current = eraser;
  const [eraserMenu, setEraserMenu] = useState(false);
  const [ink, setInk] = useState(INKS[0].value);
  const [lineSize, setLineSize] = useState(SIZES[1]);

  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [comments, setComments] = useState<Comment[]>([]);
  const [selected, setSelected] = useState<Set<Stroke>>(() => new Set());
  const selection = strokes.filter((s) => selected.has(s));
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const [textEntry, setTextEntry] = useState<TextEntry | null>(null);
  const textEntryRef = useRef(textEntry);
  textEntryRef.current = textEntry;
  const [hover, setHover] = useState<Handle | null>(null);

  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pointers = useRef(new Map<number, Point>());
  const drawing = useRef<{ pointerId: number; stroke: Stroke } | null>(null);
  const erasing = useRef<{ pointerId: number; reach: number } | null>(null);
  const selecting = useRef<{ pointerId: number; points: Point[]; erase: boolean } | null>(null);
  const transforming = useRef<Transform | null>(null);
  const previousToolRef = useRef<{ pointerId: number; tool: Tool } | null>(null);

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const canvasW = Math.round(SURFACE_W * dpr);
  const canvasH = Math.round(SURFACE_H * dpr);

  function fit() {
    const stage = stageRef.current?.getBoundingClientRect();
    if (!stage) return;
    const z = clampZoom(Math.min(1, (stage.width - 48) / SURFACE_W, (stage.height - 48) / SURFACE_H));
    setView({ zoom: z, x: 0, y: 0 });
  }

  useLayoutEffect(() => {
    fit();
  }, []);

  function zoomTo(nextZoom: number, at?: Point) {
    const stage = stageRef.current?.getBoundingClientRect();
    if (!stage) return;
    setView((v) => {
      const z = clampZoom(nextZoom);
      const px = at ? at.x - stage.left - stage.width / 2 : 0;
      const py = at ? at.y - stage.top - stage.height / 2 : 0;
      return { zoom: z, x: px - ((px - v.x) * z) / v.zoom, y: py - ((py - v.y) * z) / v.zoom };
    });
  }

  function surfacePoint(e: { clientX: number; clientY: number }): Point | null {
    const stage = stageRef.current?.getBoundingClientRect();
    if (!stage) return null;
    const { zoom, x, y } = viewRef.current;
    return {
      x: (e.clientX - stage.left - stage.width / 2 - x) / zoom + SURFACE_W / 2,
      y: (e.clientY - stage.top - stage.height / 2 - y) / zoom + SURFACE_H / 2,
    };
  }

  function commitText() {
    const entry = textEntryRef.current;
    if (!entry) return;
    textEntryRef.current = null;
    setTextEntry(null);
    if (entry.value.trim()) {
      setStrokes((all) => [
        ...all,
        { type: "text", color: entry.color, points: [{ x: entry.x, y: entry.y, width: entry.size }], text: entry.value },
      ]);
    }
  }

  function cancelText() {
    textEntryRef.current = null;
    setTextEntry(null);
  }

  // Focus text input when placed
  const textAt = textEntry && `${textEntry.x},${textEntry.y}`;
  useEffect(() => {
    if (!textAt) return;
    const t = setTimeout(() => textInputRef.current?.focus());
    return () => clearTimeout(t);
  }, [textAt]);

  // Drop selection when leaving select tool
  useEffect(() => {
    if (tool === "select") return;
    setSelected(new Set());
    setHover(null);
  }, [tool]);

  // Keyboard shortcuts (Escape, Delete/Backspace, Ctrl+Z)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (textEntryRef.current) cancelText();
        else if (eraserMenu) setEraserMenu(false);
        else if (comments.some((c) => c.isExpanded)) {
          setComments((all) => all.filter((c) => !c.isExpanded || c.text.trim()).map((c) => ({ ...c, isExpanded: false })));
        } else if (selectionRef.current.length && !transforming.current) {
          setSelected(new Set());
        } else if (!submitting) {
          onClose();
        }
        return;
      }
      if (isTyping(e.target)) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selectionRef.current.length && !transforming.current) {
        e.preventDefault();
        const gone = new Set(selectionRef.current);
        setStrokes((all) => all.filter((s) => !gone.has(s)));
        setSelected(new Set());
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        setStrokes((all) => all.slice(0, -1));
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [eraserMenu, comments, submitting, onClose]);

  // Wheel zoom
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomTo(viewRef.current.zoom * Math.exp(-e.deltaY / 400), { x: e.clientX, y: e.clientY });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, []);

  function redraw() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(canvas.width / SURFACE_W, canvas.height / SURFACE_H);
    const active = drawing.current?.stroke;
    drawStrokes(ctx, active ? [...strokes, active] : strokes);
    if (selecting.current) drawLassoOutline(ctx, selecting.current.points, view.zoom);
    const tr = transforming.current;
    if (tr?.handle === "rotate") drawSelection(ctx, tr.box, view.zoom, tr.angle);
    else if (selection.length) drawSelection(ctx, selectionBox(selection), view.zoom, 0);
  }

  useLayoutEffect(redraw, [strokes, selected, view.zoom, canvasW, canvasH]);

  const busy = () => !!(drawing.current || erasing.current || selecting.current || transforming.current);
  const draws = (e: ReactPointerEvent) => tool !== "pan" && (e.pointerType === "pen" || e.pointerType === "mouse");
  const lineWidth = lineSize / view.zoom;
  const freehandPoint = (point: Point, pointerType: string, pressure: number) =>
    pointerType === "pen" ? { ...point, width: lineWidth, pressure } : { ...point, width: lineWidth };

  function replaceStrokes(next: Map<Stroke, Stroke>) {
    setStrokes((all) => all.map((s) => next.get(s) ?? s));
    setSelected((picked) => new Set([...picked].map((s) => next.get(s) ?? s)));
  }

  function eraseAt(point: Point, reach: number) {
    setStrokes((all) => {
      const kept = all.filter((s) => !touches(s, point, reach));
      return kept.length === all.length ? all : kept;
    });
  }

  function eraseDown(activeEraser: Eraser, point: Point, pointerId: number) {
    if (activeEraser === "erase") {
      const reach = Math.max(lineSize, ERASER_MIN_REACH) / view.zoom;
      erasing.current = { pointerId, reach };
      eraseAt(point, reach);
    } else {
      selecting.current = { pointerId, points: [point], erase: true };
    }
  }

  function pointerDown(e: ReactPointerEvent) {
    const right = e.pointerType === "mouse" && e.button === 2;
    if (e.button !== 0 && e.pointerType === "mouse" && !right) return;
    if (submitting) return;
    e.currentTarget.setPointerCapture(e.pointerId);

    if (right) {
      e.preventDefault();
      if (busy()) return;
      commitText();
      setEraserMenu(false);
      const activeEraser = isEraser(tool) ? tool : eraserRef.current;
      if (!isEraser(tool)) {
        previousToolRef.current = { pointerId: e.pointerId, tool };
        setTool(activeEraser);
      }
      const pt = surfacePoint(e);
      if (pt) eraseDown(activeEraser, pt, e.pointerId);
      return;
    }

    if (draws(e)) {
      if (busy()) return;
      const pt = surfacePoint(e);
      if (!pt) return;
      if (isEraser(tool)) return eraseDown(tool, pt, e.pointerId);
      if (tool === "select") {
        const box = selection.length ? selectionBox(selection) : null;
        const handle = box && selectionHandle(box, pt, view.zoom);
        if (box && handle) {
          transforming.current = { pointerId: e.pointerId, handle, from: pt, box, originals: selection, current: selection, angle: 0 };
          return;
        }
        setSelected(new Set());
        setHover(null);
        selecting.current = { pointerId: e.pointerId, points: [pt], erase: false };
        return;
      }
      if (tool === "comment") {
        commitText();
        const comment: Comment = { id: newId(), x: pt.x, y: pt.y, text: "", isExpanded: true, page: 0 };
        setComments((all) => [
          ...all.filter((c) => !c.isExpanded || c.text.trim()).map((c) => ({ ...c, isExpanded: false })),
          comment,
        ]);
        return;
      }
      if (tool === "text") {
        if (textEntryRef.current) commitText();
        else setTextEntry({ ...pt, size: textSize(lineSize) / view.zoom, color: ink, value: "" });
        return;
      }
      if (tool === "pan") return;
      const stroke: Stroke = isShape(tool)
        ? { type: tool, color: ink, points: [{ ...pt, width: lineWidth }] }
        : { type: tool, color: ink, points: [freehandPoint(pt, e.pointerType, e.pressure)], taper: e.pointerType === "pen" ? "pen" : "speed" };
      drawing.current = { pointerId: e.pointerId, stroke };
      if (!isShape(tool)) redraw();
      return;
    }

    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }

  function pointerMove(e: ReactPointerEvent) {
    const active = drawing.current;
    if (active?.pointerId === e.pointerId) {
      const { stroke } = active;
      if (isShape(stroke.type)) {
        const pt = surfacePoint(e);
        if (!pt) return;
        stroke.points[1] = { ...pt, width: stroke.points[0].width };
        redraw();
        return;
      }
      const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const ev of events.length ? events : [e.nativeEvent]) {
        const pt = surfacePoint(ev);
        if (pt) stroke.points.push(freehandPoint(pt, e.pointerType, ev.pressure));
      }
      redraw();
      return;
    }

    const activeEraser = erasing.current;
    if (activeEraser?.pointerId === e.pointerId) {
      const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const ev of events.length ? events : [e.nativeEvent]) {
        const pt = surfacePoint(ev);
        if (pt) eraseAt(pt, activeEraser.reach);
      }
      return;
    }

    const tr = transforming.current;
    if (tr?.pointerId === e.pointerId) {
      const pt = surfacePoint(e);
      if (!pt) return;
      const { strokes: next, angle } = transformStrokes(tr.originals, tr.box, tr.handle, tr.from, pt);
      tr.angle = angle;
      replaceStrokes(new Map(tr.current.map((s, i) => [s, next[i]])));
      tr.current = next;
      return;
    }

    const lasso = selecting.current;
    if (lasso?.pointerId === e.pointerId) {
      const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const ev of events.length ? events : [e.nativeEvent]) {
        const pt = surfacePoint(ev);
        if (pt) lasso.points.push(pt);
      }
      redraw();
      return;
    }

    if (tool === "select" && draws(e) && !pointers.current.has(e.pointerId)) {
      const pt = surfacePoint(e);
      setHover(pt && selection.length ? selectionHandle(selectionBox(selection), pt, view.zoom) : null);
      return;
    }

    const last = pointers.current.get(e.pointerId);
    if (!last) return;
    const others = [...pointers.current].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
    const next = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, next);
    if (others.length === 0) {
      setView((v) => ({ ...v, x: v.x + next.x - last.x, y: v.y + next.y - last.y }));
      return;
    }
    const other = others[0];
    const before = { mid: midpoint(last, other), distance: distance(last, other) };
    const after = { mid: midpoint(next, other), distance: distance(next, other) };
    const stage = stageRef.current?.getBoundingClientRect();
    if (!stage || !before.distance) return;
    const center = { x: stage.left + stage.width / 2, y: stage.top + stage.height / 2 };
    setView((v) => {
      const zoom = clampZoom((v.zoom * after.distance) / before.distance);
      const from = { x: before.mid.x - center.x, y: before.mid.y - center.y };
      const to = { x: after.mid.x - center.x, y: after.mid.y - center.y };
      return { zoom, x: to.x - ((from.x - v.x) * zoom) / v.zoom, y: to.y - ((from.y - v.y) * zoom) / v.zoom };
    });
  }

  function pointerUp(e: ReactPointerEvent) {
    pointers.current.delete(e.pointerId);
    if (transforming.current?.pointerId === e.pointerId) {
      transforming.current = null;
      setSelected((p) => new Set(p));
    } else if (erasing.current?.pointerId === e.pointerId) {
      erasing.current = null;
    } else if (selecting.current?.pointerId === e.pointerId) {
      const lasso = selecting.current;
      selecting.current = null;
      if (lasso.points.length >= 3) {
        const inside = new Set(strokes.filter((s) => lassoed(s, lasso.points)));
        if (lasso.erase) setStrokes((all) => all.filter((s) => !inside.has(s)));
        else setSelected(inside);
      } else {
        redraw();
      }
    } else if (drawing.current?.pointerId === e.pointerId) {
      const finished = drawing.current.stroke;
      drawing.current = null;
      if (!isShape(finished.type) || finished.points.length >= 2) {
        setStrokes((all) => [...all, finished]);
      } else {
        redraw();
      }
    }

    const prev = previousToolRef.current;
    if (prev?.pointerId === e.pointerId) {
      previousToolRef.current = null;
      if (isEraser(toolRef.current)) setTool(prev.tool);
    }
  }

  async function handleSendRevision() {
    if (submitting) return;
    commitText();
    const svgEl = illustrationRef.current?.getSvgElement();
    if (!svgEl) {
      setError("Illustration stage is not ready.");
      return;
    }

    const activeComments = comments.filter((c) => c.text.trim().length > 0);
    setSubmitting(true);
    setError(null);
    try {
      const file = await compositeIllustrationWithMarkup(
        svgEl,
        strokes,
        activeComments,
        { width: SURFACE_W, height: SURFACE_H },
        `${scene.id || "illustration"}-markup.png`,
      );
      const uploaded = await uploadFile(spaceId, file);

      const unitLabel = scene.units ? ` in ${scene.units}` : "";
      const lines: string[] = [
        `Please revise the technical illustration "${scene.title}" (id: \`${scene.id}\`) based on my attached redline markup image.`,
      ];

      if (activeComments.length > 0) {
        lines.push("", `Pinned comments (world coordinates${unitLabel}):`);
        activeComments.forEach((c, idx) => {
          const [wx, wy] = illustrationRef.current?.screenToWorld([c.x, c.y]) ?? [0, 0];
          const u = scene.units ? ` ${scene.units}` : "";
          lines.push(`${idx + 1}. (${coordFmt(wx)}, ${coordFmt(wy)})${u}: ${c.text.trim()}`);
        });
      }

      if (notes.trim()) {
        lines.push("", `Revision notes: ${notes.trim()}`);
      }

      sendChatTurn({
        text: lines.join("\n"),
        attachments: [
          {
            name: uploaded.name,
            url: uploaded.url,
            size: file.size,
            content_type: "image/png",
          },
        ],
      });
      onClose();
    } catch (err) {
      setError(`Could not send revision (${message(err)}).`);
    } finally {
      setSubmitting(false);
    }
  }

  const savedCommentCount = comments.filter((c) => c.text.trim()).length;
  const cursor =
    tool === "pan"
      ? "cursor-grab active:cursor-grabbing"
      : tool === "text"
        ? "cursor-text"
        : tool === "select"
          ? (hover ? HANDLE_CURSORS[hover] : "cursor-default")
          : "cursor-crosshair";

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Markup & Revise: ${scene.title}`}
      className="fixed inset-0 z-50 flex flex-col bg-background/95 backdrop-blur-sm"
    >
      {/* Top markup toolbar */}
      <div
        role="toolbar"
        aria-label="Illustration markup tools"
        className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border-default bg-surface-panel px-4 py-2"
      >
        <div className="mr-2 flex min-w-0 flex-col">
          <span className="truncate text-xs font-semibold text-text-primary">Markup &amp; Revise</span>
          <span className="truncate font-mono text-[11px] text-text-muted">{scene.title}</span>
        </div>
        <ToolbarDivider />
        <MarkupTools
          tool={tool}
          onTool={(next) => {
            commitText();
            previousToolRef.current = null;
            setTool(next);
          }}
          eraser={eraser}
          onEraser={setEraser}
          eraserMenu={eraserMenu}
          onEraserMenu={setEraserMenu}
          ink={ink}
          onInk={(val) => {
            setInk(val);
            if (tool === "select" && selection.length) {
              replaceStrokes(new Map(selection.map((s) => [s, { ...s, color: val }])));
            } else if (tool === "pan" || tool === "select" || isEraser(tool)) {
              setTool("draw");
            }
          }}
          lineSize={lineSize}
          onLineSize={setLineSize}
        />
        <ToolbarDivider />
        <Segment on={false} label="Undo last stroke (Ctrl+Z)" disabled={strokes.length === 0} onClick={() => setStrokes((s) => s.slice(0, -1))}>
          <ToolIcon path="M5.5 3.5L2.5 6.5l3 3 M2.5 6.5h7a4 4 0 0 1 0 8h-3" />
        </Segment>
        <Segment
          on={false}
          label="Clear all markup"
          disabled={strokes.length === 0 && comments.length === 0}
          onClick={() => {
            cancelText();
            setStrokes([]);
            setComments([]);
            setSelected(new Set());
          }}
        >
          <ToolIcon path="M2.5 4.5h11 M6 4.5V3h4v1.5 M4 4.5l.7 9h6.6l.7-9 M6.8 7v4.5 M9.2 7v4.5" />
        </Segment>
        <div className="ml-auto flex items-center gap-1">
          <Segment on={false} label="Zoom out" onClick={() => zoomTo(view.zoom / ZOOM_STEP)}>
            −
          </Segment>
          <button
            type="button"
            onClick={fit}
            title="Fit illustration"
            className="eng-mono rounded px-2 py-1 text-xs text-text-secondary hover:bg-surface-raised hover:text-text-primary"
          >
            {Math.round(view.zoom * 100)}%
          </button>
          <Segment on={false} label="Zoom in" onClick={() => zoomTo(view.zoom * ZOOM_STEP)}>
            +
          </Segment>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-center justify-between border-b border-border-default bg-red-500/10 px-4 py-1.5 text-xs text-red-400">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-text-muted hover:text-text-primary">
            Dismiss
          </button>
        </div>
      )}

      {/* Stage with layered SVG + interactive markup canvas + comment pins */}
      <div
        ref={stageRef}
        data-testid="markup-modal-stage"
        className={`relative min-h-0 flex-1 overflow-hidden touch-none select-none bg-background ${cursor}`}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerUp}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div
          className="absolute left-1/2 top-1/2 rounded-lg border border-border-default shadow-2xl overflow-hidden"
          style={{
            width: SURFACE_W,
            height: SURFACE_H,
            transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
            transformOrigin: "center center",
          }}
        >
          <IllustrationStage
            ref={illustrationRef}
            scene={scene}
            exaggerationFactor={exaggerationFactor}
            width={SURFACE_W}
            height={SURFACE_H}
            interactive={false}
          />
          <canvas
            ref={canvasRef}
            width={canvasW}
            height={canvasH}
            data-testid="markup-modal-canvas"
            className="pointer-events-none absolute inset-0 h-full w-full"
          />
          {/* Text entry input */}
          {textEntry && (
            <input
              ref={textInputRef}
              aria-label="Markup text"
              value={textEntry.value}
              onChange={(e) => setTextEntry({ ...textEntry, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitText();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelText();
                }
              }}
              onBlur={commitText}
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute m-0 select-text border-0 bg-transparent p-0"
              style={{
                left: textEntry.x,
                top: textEntry.y,
                font: textFont(textEntry.size),
                lineHeight: 1,
                color: textEntry.color,
                width: textWidth(textEntry.value, textEntry.size) + textEntry.size,
                outline: `${1.5 / view.zoom}px dashed currentColor`,
                outlineOffset: 2 / view.zoom,
              }}
            />
          )}
          {/* Pinned comments */}
          {comments.map((c) => (
            <CommentPin
              key={c.id}
              comment={c}
              zoom={view.zoom}
              editable={true}
              onToggle={() =>
                setComments((all) =>
                  all
                    .filter((x) => x.id === c.id || !x.isExpanded || x.text.trim())
                    .map((x) => (x.id === c.id ? { ...x, isExpanded: !x.isExpanded } : { ...x, isExpanded: false })),
                )
              }
              onSave={(text) =>
                setComments((all) =>
                  text.trim()
                    ? all.map((x) => (x.id === c.id ? { ...x, text, isExpanded: false } : x))
                    : all.filter((x) => x.id !== c.id),
                )
              }
              onDelete={() => setComments((all) => all.filter((x) => x.id !== c.id))}
            />
          ))}
        </div>
      </div>

      {/* Bottom revision notes & send bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-border-default bg-surface-panel px-4 py-3">
        <div className="flex items-center gap-2 text-xs text-text-muted">
          <span className="chip !py-0.5 !text-[11px]">
            {strokes.length} stroke{strokes.length === 1 ? "" : "s"}
          </span>
          <span className="chip !py-0.5 !text-[11px]">
            {savedCommentCount} comment{savedCommentCount === 1 ? "" : "s"}
          </span>
        </div>
        <input
          type="text"
          aria-label="Revision notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void handleSendRevision();
            }
          }}
          placeholder="Add optional revision notes (e.g. Move point load to x = 2.5 m)…"
          className="field min-w-[240px] flex-1 !py-2 text-xs"
        />
        <div className="flex items-center gap-2">
          <button type="button" onClick={onClose} disabled={submitting} className="btn !min-h-9 !text-xs">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSendRevision()}
            disabled={submitting}
            className="btn-primary !min-h-9 !text-xs"
          >
            {submitting ? "Sending…" : "Send revision to Co-pilot"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
