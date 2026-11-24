import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type NodeViewProps } from "@tiptap/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";

import { WIDGET_REMOVAL_CONFIRMED } from "../extensions/WidgetRemovalGuard";
import { errorDetail, getJson, message, uploadFile } from "../lib/api";
import MediaLightbox, { isPdfUrl, markupUrlOf } from "./MediaLightbox";
import {
  drawStrokes,
  loadPdf,
  MAX_CANVAS_AREA,
  MAX_CANVAS_SIDE,
  PDF_RENDER_DELAY,
  PDF_SCALE,
  strokesByPage,
  type Comment,
  type MediaMarkup,
  type Stroke,
} from "./markupCore";
import { CommentPin, Segment, ToolIcon } from "./markupUi";
import { mediaWidth, PdfBlock } from "./noteFormatting";
import { EXPAND_ICON } from "./WhiteboardWidget";

const TRASH_ICON = "M2.5 4.5h11 M6 4.5V3h4v1.5 M4 4.5l.7 9h6.6l.7-9 M6.8 7v4.5 M9.2 7v4.5";
/** A box with an arrow out of it, for opening in another program. */
const OPEN_ICON = "M9.5 2.5h4v4 M13.5 2.5 8 8 M12 9.5v3.5a.5.5 0 0 1-.5.5h-8.5a.5.5 0 0 1-.5-.5V4.5a.5.5 0 0 1 .5-.5H6.5";
/** An arrow down onto a tray, for downloading. */
const DOWNLOAD_ICON = "M8 2.5v7.5 M4.8 7 8 10.2 11.2 7 M2.5 11.5v2h11v-2";
/** Arrows out to both sides, for the wide layout; in from both sides, for the column's. */
const WIDE_ICON = "M1.5 8h13 M4 5.5 1.5 8 4 10.5 M12 5.5 14.5 8 12 10.5";
const NARROW_ICON = "M1.5 8h4.5 M10 8h4.5 M3.5 5.5 6 8 3.5 10.5 M12.5 5.5 10 8 12.5 10.5";
/** A link's chain, for showing the PDF as a link instead. */
const LINK_ICON = "M6.7 9.3a3 3 0 0 0 4.2 0l2.4-2.4a3 3 0 0 0-4.2-4.2L8 3.8 M9.3 6.7a3 3 0 0 0-4.2 0L2.7 9.1a3 3 0 0 0 4.2 4.2L8 12.2";

/** A PDF document's icon: a page with a folded corner and "PDF" lines, in a 16 × 16 box. */
export function PdfIcon({ size = 16 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 1.8h5.4l3.1 3.1v8.6a.7.7 0 0 1-.7.7H4a.7.7 0 0 1-.7-.7V2.5a.7.7 0 0 1 .7-.7z" />
      <path d="M9.3 1.8v3.2h3.2" />
      <path d="M5.4 8.4h5.2 M5.4 10.6h5.2 M5.4 12.6h3" />
    </svg>
  );
}

/** What an embedded PDF shows: the file at `src`, under `title`, `height` pixels tall, `width` percent of the column. */
export type PdfEmbedData = { src: string; title?: string; height?: number; width?: number };

export const DEFAULT_PDF_HEIGHT = 560;
export const COMPACT_PDF_HEIGHT = 340;
export const MIN_PDF_HEIGHT = 260;
export const MAX_PDF_HEIGHT = 1200;
const PDF_MIN_ZOOM = 0.5;
const PDF_MAX_ZOOM = 3;
const PDF_ZOOM_STEP = 1.2;
/** The wide layout's width, in percent of the text column. */
const WIDE_PDF_WIDTH = 140;
/** Space around and between the pages in the viewer (px). */
const PAGE_PAD = 12;

const clampZoom = (zoom: number) => Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, zoom));
const clampHeight = (height: number) => Math.round(Math.min(MAX_PDF_HEIGHT, Math.max(MIN_PDF_HEIGHT, height)));

/** A link a PDF can be shown from: a path on this site, or a web URL. Never `javascript:`, `data:` and the like. */
export function isSafePdfSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/")) return !trimmed.startsWith("//");
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** A ```pdf block's JSON, read: a PDF to show (with a safe `src`), or one yet to be pointed at a file. */
export function parsePdfBlock(json: string): { kind: "pdf"; data: PdfEmbedData } | { kind: "empty" } {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { kind: "empty" };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { kind: "empty" };
  const obj = raw as Record<string, unknown>;
  if (typeof obj.src !== "string" || !isSafePdfSrc(obj.src)) return { kind: "empty" };
  const title = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : undefined;
  const height = typeof obj.height === "number" && Number.isFinite(obj.height) ? clampHeight(obj.height) : undefined;
  const width = mediaWidth(obj.width) ?? undefined;
  return {
    kind: "pdf",
    data: { src: obj.src.trim(), ...(title && { title }), ...(height !== undefined && { height }), ...(width !== undefined && { width }) },
  };
}

/** A PDF's name to show: its title, else the end of its path. */
export function pdfTitle(src: string, title?: string | null): string {
  if (title?.trim()) return title.trim();
  const last = src.split(/[?#]/)[0].split("/").pop() ?? "";
  try {
    return decodeURIComponent(last) || "PDF";
  } catch {
    return last || "PDF";
  }
}

/** True for a link to a file uploaded to the space. */
function isAttachmentHref(href: string | null | undefined): href is string {
  return !!href && href.includes("/api/notes/image/");
}

/** Open a stored file with its default program, on the machine running Co-Pilot (see workbookStore.openInNativeApp). */
async function openInNativeApp(src: string): Promise<void> {
  const [path, query] = src.split("?");
  try {
    const res = await fetch(`${path}/open${query ? `?${query}` : ""}`, { method: "POST" });
    if (!res.ok) throw new Error(await errorDetail(res));
  } catch (err) {
    window.alert(`Could not open the PDF (${message(err)}).`);
  }
}

/** A PDF the note links to (or embeds): its link and file name. */
export type PdfAttachment = { href: string; label: string };

const FRAME = "pdf-frame relative my-4 overflow-hidden rounded-lg border bg-surface-raised";

/** An embedded PDF not yet pointed at a file: pick one of the PDFs the note has (`attachments`), or upload one. */
function PdfPicker({
  attachments,
  spaceId,
  onPick,
  onRemove,
  selected,
}: {
  attachments: PdfAttachment[];
  spaceId?: number;
  onPick: (src: string, title: string) => void;
  onRemove?: () => void;
  selected: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const button =
    "flex items-center gap-2 rounded-md border border-border-default px-3 py-1.5 text-[14px] text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50";

  async function upload(file: File) {
    if (spaceId === undefined) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
      setError(`${file.name} isn't a PDF.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { url, name } = await uploadFile(spaceId, file);
      onPick(url, name || file.name);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-pdf-frame className={`${FRAME} print:hidden ${selected ? "border-accent" : "border-border-default"}`}>
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex items-center gap-2 text-[15px] font-medium text-text-primary">
          <PdfIcon />
          Embedded PDF
          <span className="font-normal text-text-muted">· choose a PDF to show in the note</span>
        </div>
        {attachments.length > 0 && (
          <ul className="flex flex-col gap-1">
            {attachments.map((a) => (
              <li key={a.href}>
                <button type="button" disabled={busy} onClick={() => onPick(a.href, a.label)} className={`${button} w-full text-left`}>
                  <PdfIcon size={14} />
                  <span className="truncate">{a.label}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy || spaceId === undefined} onClick={() => fileRef.current?.click()} className={button}>
            {busy ? "Uploading…" : "Upload PDF"}
          </button>
          {onRemove && (
            <button type="button" onClick={onRemove} className="ml-auto text-[13px] text-text-muted hover:text-text-primary">
              Remove
            </button>
          )}
        </div>
        {error && <p className="text-[13px] text-accent">{error}</p>}
        <input
          ref={fileRef}
          type="file"
          accept=".pdf,application/pdf"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void upload(file);
          }}
        />
      </div>
    </div>
  );
}

/** A page's size in surface units (its viewport at `PDF_SCALE`), as the markup sidecar's coordinates are. */
type PageMetrics = { width: number; height: number };

/** The scale a page fits the viewer at (1 is its surface size), before zooming. */
const fitScale = (stageWidth: number, page: PageMetrics) => Math.min(1.5, Math.max(0.25, (stageWidth - 2 * PAGE_PAD) / page.width));

/** The canvas pixels per surface unit for a page shown at `scale`, within the browser's canvas limits. */
function pixelScale(page: PageMetrics, scale: number): number {
  return Math.min(
    window.devicePixelRatio * scale,
    MAX_CANVAS_SIDE / Math.max(page.width, page.height),
    Math.sqrt(MAX_CANVAS_AREA / (page.width * page.height)),
  );
}

/** One page of the PDF, drawn at its shown size; drawn again (after a moment) as it's zoomed. */
function InlinePdfPage({ pdf, index, page, scale, onError }: { pdf: PDFDocumentProxy; index: number; page: PageMetrics; scale: number; onError: (error: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pixels = pixelScale(page, scale);
  const canvasWidth = Math.max(1, Math.round(page.width * pixels));
  const canvasHeight = Math.max(1, Math.round(page.height * pixels));

  useEffect(() => {
    const shown = canvasRef.current;
    if (!shown) return;
    let cancelled = false;
    let task: RenderTask | null = null;
    const render = async () => {
      try {
        const pdfPage = await pdf.getPage(index + 1);
        if (cancelled) return;
        const offscreen = document.createElement("canvas");
        offscreen.width = canvasWidth;
        offscreen.height = canvasHeight;
        task = pdfPage.render({ canvas: offscreen, viewport: pdfPage.getViewport({ scale: (PDF_SCALE * canvasWidth) / page.width }) });
        await task.promise;
        if (cancelled) return;
        shown.width = offscreen.width;
        shown.height = offscreen.height;
        shown.getContext("2d")?.drawImage(offscreen, 0, 0);
        shown.dataset.rendered = "true";
      } catch (err) {
        if (!cancelled && !(err instanceof Error && err.name === "RenderingCancelledException")) onError(`Could not show page ${index + 1} (${message(err)}).`);
      }
    };
    const timer = setTimeout(() => void render(), shown.dataset.rendered ? PDF_RENDER_DELAY : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      task?.cancel();
    };
  }, [pdf, index, page.width, canvasWidth, canvasHeight, onError]);

  return <canvas ref={canvasRef} aria-label={`Page ${index + 1}`} data-page={index + 1} className="block h-full w-full bg-white" />;
}

/** A page's markup from the sidecar, read-only: its strokes on a canvas, and its comments' pins, which open to be read. */
function PageMarkupOverlay({ strokes, comments, page, scale }: { strokes: Stroke[]; comments: Comment[]; page: PageMetrics; scale: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [open, setOpen] = useState<string | null>(null);
  const pixels = pixelScale(page, scale);
  const canvasWidth = Math.max(1, Math.round(page.width * pixels));
  const canvasHeight = Math.max(1, Math.round(page.height * pixels));

  useLayoutEffect(() => {
    const context = canvasRef.current?.getContext("2d");
    if (!context) return;
    context.resetTransform();
    context.clearRect(0, 0, canvasWidth, canvasHeight);
    context.scale(canvasWidth / page.width, canvasHeight / page.height);
    drawStrokes(context, strokes);
  }, [strokes, page, canvasWidth, canvasHeight]);

  return (
    <>
      {strokes.length > 0 && <canvas ref={canvasRef} width={canvasWidth} height={canvasHeight} className="pointer-events-none absolute inset-0 h-full w-full" />}
      {comments.length > 0 && (
        <span className="absolute left-0 top-0 block" style={{ width: page.width, height: page.height, transform: `scale(${scale})`, transformOrigin: "0 0" }}>
          {comments.map((c) => (
            <CommentPin
              key={c.id}
              comment={{ ...c, isExpanded: open === c.id }}
              zoom={scale}
              editable={false}
              onToggle={() => setOpen((id) => (id === c.id ? null : c.id))}
              onSave={() => setOpen(null)}
              onDelete={() => setOpen(null)}
            />
          ))}
        </span>
      )}
    </>
  );
}

const toolButton =
  "flex h-7 min-w-7 items-center justify-center rounded px-1.5 text-[13px] text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40";

/**
 * An embedded PDF, shown inline: its pages in a column in a box of its own height, scrolled with the wheel (Ctrl/Cmd +
 * wheel zooms), with only the pages near the view drawn. A header holds page and zoom controls, and buttons to expand
 * it (to the lightbox, where it's marked up while `editable`), open it in its default program, download it and, while
 * `editable`, widen it, show it as a link again or remove it. Its stored markup shows over its pages. While editable,
 * its bottom edge drags to change its height.
 */
function PdfInlineViewer({
  data,
  editable,
  compact,
  selected,
  onChange,
  onRemove,
  onCollapseToLink,
}: {
  data: PdfEmbedData;
  editable: boolean;
  compact: boolean;
  selected: boolean;
  onChange?: (data: PdfEmbedData) => void;
  onRemove?: () => void;
  onCollapseToLink?: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState<PageMetrics[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [stageWidth, setStageWidth] = useState(0);
  const [scroll, setScroll] = useState({ top: 0, height: 0 });
  const [lightbox, setLightbox] = useState(false);
  const [markupVersion, setMarkupVersion] = useState(0);
  const [markup, setMarkup] = useState<MediaMarkup | null>(null);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  // Where the view was (as a fraction of the pages' height) when the zoom changed, so it stays there.
  const keepFraction = useRef<number | null>(null);
  const markupUrl = markupUrlOf(data.src);
  const title = pdfTitle(data.src, data.title);
  const height = dragHeight ?? data.height ?? (compact ? COMPACT_PDF_HEIGHT : DEFAULT_PDF_HEIGHT);
  const onError = useMemo(() => (msg: string) => setError(msg), []);

  // The PDF's loaded as it's shown, and let go when it's gone (or shows another file).
  useEffect(() => {
    let cancelled = false;
    let task: PDFDocumentLoadingTask | null = null;
    setPdf(null);
    setPages(null);
    setError(null);
    loadPdf(data.src)
      .then((loading) => {
        task = loading;
        if (cancelled) void loading.destroy();
        return loading.promise;
      })
      .then(
        (doc) => !cancelled && setPdf(doc),
        (err) => !cancelled && setError(`Could not open the PDF (${message(err)}).`),
      );
    return () => {
      cancelled = true;
      void task?.destroy();
    };
  }, [data.src]);

  // Every page measured once it's loaded.
  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1))).then(
      (pdfPages) => {
        if (cancelled) return;
        setPages(pdfPages.map((p) => {
          const { width, height } = p.getViewport({ scale: PDF_SCALE });
          return { width, height };
        }));
      },
      (err) => !cancelled && setError(`Could not show the PDF's pages (${message(err)}).`),
    );
    return () => {
      cancelled = true;
    };
  }, [pdf]);

  // Its markup, loaded again whenever the lightbox (which may have changed it) closes.
  useEffect(() => {
    if (!markupUrl) {
      setMarkup(null);
      return;
    }
    const controller = new AbortController();
    getJson<MediaMarkup>(markupUrl, controller.signal).then(
      (sidecar) => setMarkup(sidecar),
      () => !controller.signal.aborted && setMarkup(null),
    );
    return () => controller.abort();
  }, [markupUrl, markupVersion]);

  const strokes = useMemo(() => (markup ? strokesByPage(markup) : new Map<number, Stroke[]>()), [markup]);

  // The viewer's width, which the pages fit; and where it's scrolled to.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      setStageWidth(el.clientWidth);
      setScroll({ top: el.scrollTop, height: el.clientHeight });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [pages]);

  // Ctrl/Cmd + wheel zooms the PDF rather than the page (so it isn't a passive listener).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      changeZoom((z) => (event.deltaY < 0 ? z * PDF_ZOOM_STEP : z / PDF_ZOOM_STEP));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [pages]);

  function changeZoom(next: (zoom: number) => number) {
    const el = scrollRef.current;
    if (el && el.scrollHeight > 0) keepFraction.current = (el.scrollTop + el.clientHeight / 2) / el.scrollHeight;
    setZoom((z) => clampZoom(next(z)));
  }

  // Each page's scale, top and size on screen.
  const layout = useMemo(() => {
    if (!pages || !stageWidth) return null;
    let top = PAGE_PAD;
    const laid = pages.map((page) => {
      const scale = fitScale(stageWidth, page) * zoom;
      const box = { top, width: page.width * scale, height: page.height * scale, scale };
      top += box.height + PAGE_PAD;
      return box;
    });
    return { boxes: laid, total: top };
  }, [pages, stageWidth, zoom]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const fraction = keepFraction.current;
    if (!el || fraction === null || !layout) return;
    keepFraction.current = null;
    el.scrollTop = Math.max(0, fraction * el.scrollHeight - el.clientHeight / 2);
  }, [layout]);

  const numPages = pages?.length ?? 0;
  // The page at the middle of the view, counted from 1.
  const currentPage = useMemo(() => {
    if (!layout) return 1;
    const middle = scroll.top + scroll.height / 2;
    const index = layout.boxes.findIndex((b) => middle < b.top + b.height + PAGE_PAD / 2);
    return (index < 0 ? layout.boxes.length - 1 : index) + 1;
  }, [layout, scroll]);

  const isNearViewport = (box: { top: number; height: number }) => {
    const reach = Math.max(scroll.height, 200) * 1.5;
    return box.top + box.height >= scroll.top - reach && box.top <= scroll.top + scroll.height + reach;
  };

  function goTo(page: number) {
    const el = scrollRef.current;
    const box = layout?.boxes[page - 1];
    if (!el || !box) return;
    el.scrollTo({ top: box.top - PAGE_PAD, behavior: "smooth" });
  }

  function startResize(event: ReactPointerEvent) {
    if (!editable || !onChange) return;
    event.preventDefault();
    const startY = event.clientY;
    const start = height;
    let current = start;
    const move = (e: PointerEvent) => {
      current = clampHeight(start + e.clientY - startY);
      setDragHeight(current);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setDragHeight(null);
      if (current !== start) onChange({ ...data, height: current });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  const wide = data.width !== undefined;
  const mediaStyle = wide ? ({ "--media-scale": data.width! / 100 } as CSSProperties) : undefined;

  return (
    <div
      data-pdf-frame
      className={`${FRAME} ${wide ? "note-media" : ""} ${selected ? "border-accent" : "border-border-default"}`}
      style={mediaStyle}
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-border-default px-2 py-1 print:hidden">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] text-text-primary" title={title}>
          <PdfIcon />
          <span className="truncate">{title}</span>
        </span>
        {numPages > 1 && (
          <span className="flex items-center gap-0.5" aria-label="Pages">
            <button type="button" className={toolButton} aria-label="Previous page" title="Previous page" disabled={currentPage <= 1} onClick={() => goTo(currentPage - 1)}>
              ‹
            </button>
            <span className="min-w-12 text-center font-mono text-[12px] text-text-muted" aria-live="polite">
              {currentPage} / {numPages}
            </span>
            <button type="button" className={toolButton} aria-label="Next page" title="Next page" disabled={currentPage >= numPages} onClick={() => goTo(currentPage + 1)}>
              ›
            </button>
          </span>
        )}
        <span className="flex items-center gap-0.5" aria-label="Zoom">
          <button type="button" className={toolButton} aria-label="Zoom out" title="Zoom out" disabled={zoom <= PDF_MIN_ZOOM} onClick={() => changeZoom((z) => z / PDF_ZOOM_STEP)}>
            −
          </button>
          <button type="button" className={`${toolButton} min-w-12 font-mono text-[12px]`} title="Fit to width (100%)" aria-label="Fit to width" onClick={() => changeZoom(() => 1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" className={toolButton} aria-label="Zoom in" title="Zoom in" disabled={zoom >= PDF_MAX_ZOOM} onClick={() => changeZoom((z) => z * PDF_ZOOM_STEP)}>
            +
          </button>
        </span>
        <span className="flex items-center">
          {editable && !compact && onChange && (
            <Segment on={wide} label={wide ? "Normal width" : "Wide"} onClick={() => onChange({ ...data, width: wide ? undefined : WIDE_PDF_WIDTH })}>
              <ToolIcon path={wide ? NARROW_ICON : WIDE_ICON} />
            </Segment>
          )}
          <Segment on={false} label={editable ? "Expand to mark up" : "Expand"} onClick={() => setLightbox(true)}>
            <ToolIcon path={EXPAND_ICON} />
          </Segment>
          {isAttachmentHref(data.src) && (
            <Segment on={false} label="Open in the default app" onClick={() => void openInNativeApp(data.src)}>
              <ToolIcon path={OPEN_ICON} />
            </Segment>
          )}
          <a
            href={data.src}
            download={title || true}
            title="Download"
            aria-label="Download"
            className="flex h-8 min-w-8 items-center justify-center rounded px-2 text-text-secondary hover:bg-surface-raised hover:text-text-primary"
          >
            <ToolIcon path={DOWNLOAD_ICON} />
          </a>
          {editable && onCollapseToLink && (
            <Segment on={false} label="Show as link" onClick={onCollapseToLink}>
              <ToolIcon path={LINK_ICON} />
            </Segment>
          )}
          {editable && onRemove && (
            <Segment on={false} label="Remove the PDF from the note" onClick={onRemove}>
              <ToolIcon path={TRASH_ICON} />
            </Segment>
          )}
        </span>
      </div>
      <div
        ref={scrollRef}
        role="document"
        aria-label={title}
        onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
        className="relative overflow-auto bg-background/60 print:h-auto print:overflow-visible"
        style={{ height }}
      >
        {error ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-[14px] text-text-muted">
            <span>{error}</span>
            <a href={data.src} download={title || true} className="text-accent hover:underline">
              Download {title}
            </a>
          </div>
        ) : !layout || !pdf || !pages ? (
          <div className="flex h-full items-center justify-center text-[14px] text-text-muted" role="status">
            Loading PDF…
          </div>
        ) : (
          <div className="relative mx-auto" style={{ height: layout.total, width: Math.max(0, ...layout.boxes.map((b) => b.width)) + 2 * PAGE_PAD }}>
            {layout.boxes.map((box, i) => (
              <div
                key={i}
                data-pdf-page={i + 1}
                className="absolute left-1/2 -translate-x-1/2 shadow-md"
                style={{ top: box.top, width: box.width, height: box.height }}
              >
                {isNearViewport(box) ? (
                  <>
                    <InlinePdfPage pdf={pdf} index={i} page={pages[i]} scale={box.scale} onError={onError} />
                    <PageMarkupOverlay
                      strokes={strokes.get(i) ?? []}
                      comments={markup?.comments.filter((c) => (c.page ?? 0) === i) ?? []}
                      page={pages[i]}
                      scale={box.scale}
                    />
                  </>
                ) : (
                  <div className="h-full w-full bg-white/90" aria-hidden />
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {editable && onChange && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the PDF's height"
          data-resize-handle
          onPointerDown={startResize}
          className="flex h-2.5 cursor-ns-resize items-center justify-center border-t border-border-default bg-surface-raised hover:bg-surface-hover print:hidden"
        >
          <span className="h-0.5 w-10 rounded-full bg-text-muted/50" />
        </div>
      )}
      {lightbox && (
        <MediaLightbox
          src={data.src}
          title={title}
          editable={editable}
          onClose={() => {
            setLightbox(false);
            setMarkupVersion((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}

/**
 * A ```pdf block, as the note shows it (see parsePdfBlock): the PDF inline or, while editing, the picker for its file.
 * `onChange` gets the block's new JSON.
 */
export function PdfBlockView({
  value,
  onChange,
  editable,
  compact = false,
  onRemove,
  onCollapseToLink,
  selected = false,
  spaceId,
  attachments = [],
}: {
  value: string;
  onChange?: (json: string) => void;
  editable: boolean;
  compact?: boolean;
  onRemove?: () => void;
  onCollapseToLink?: (data: PdfEmbedData) => void;
  selected?: boolean;
  spaceId?: number;
  attachments?: PdfAttachment[];
}) {
  const block = parsePdfBlock(value);
  if (block.kind === "empty") {
    if (!editable || !onChange) return null;
    return (
      <PdfPicker
        attachments={attachments}
        spaceId={spaceId}
        selected={selected}
        onRemove={onRemove}
        onPick={(src, title) => onChange(JSON.stringify({ src, title }))}
      />
    );
  }
  return (
    <PdfInlineViewer
      data={block.data}
      editable={editable}
      compact={compact}
      selected={selected}
      onChange={onChange && ((data) => onChange(JSON.stringify(data)))}
      onRemove={onRemove}
      onCollapseToLink={onCollapseToLink && (() => onCollapseToLink(block.data))}
    />
  );
}

type PdfNodeOptions = {
  /** The space PDFs are uploaded to. */
  spaceId?: number;
  /** A narrow pane (the task panel): a shorter viewer, without the wide layout. */
  compact: boolean;
};

/**
 * The pdf node (see noteFormatting) shown as its block (see PdfBlockView). The viewer owns its events (scrolling,
 * clicks), so the editor neither selects nor types on them; each change to the block is written back into the node's
 * `data`, so it's saved with the note's markdown.
 */
export const PdfNode = PdfBlock.extend<PdfNodeOptions>({
  addOptions() {
    return { spaceId: undefined, compact: false };
  },
  addNodeView() {
    return ReactNodeViewRenderer(PdfNodeView, { stopEvent: () => true });
  },
});

function PdfNodeView({ node, editor, extension, selected, updateAttributes, deleteNode, getPos }: NodeViewProps) {
  const options = extension.options as PdfNodeOptions;
  const editable = useEditorState({ editor, selector: ({ editor: e }) => e.isEditable });
  const data = typeof node.attrs.data === "string" ? node.attrs.data : "";
  const empty = parsePdfBlock(data).kind === "empty";
  const attachments = useEditorState({
    editor,
    selector: ({ editor: e }) => (empty ? notePdfs(e.state.doc) : []),
  });

  /** Back to a link to the PDF, in a paragraph where the block was: not a removal to confirm. */
  function collapseToLink(pdfData: PdfEmbedData) {
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof pos !== "number") return;
    const { state } = editor;
    const { schema } = state;
    const label = pdfTitle(pdfData.src, pdfData.title);
    const paragraph = schema.nodes.paragraph.create(null, [schema.text(label, [schema.marks.link.create({ href: pdfData.src })])]);
    const tr = state.tr.replaceWith(pos, pos + node.nodeSize, paragraph).setMeta(WIDGET_REMOVAL_CONFIRMED, true);
    editor.view.dispatch(tr);
    editor.commands.focus();
  }

  return (
    <NodeViewWrapper className="pdf-node">
      <PdfBlockView
        value={data}
        onChange={(json) => {
          if (json !== data) updateAttributes({ data: json });
        }}
        editable={editable}
        compact={options.compact}
        onRemove={deleteNode}
        onCollapseToLink={collapseToLink}
        selected={selected}
        spaceId={options.spaceId}
        attachments={attachments}
      />
    </NodeViewWrapper>
  );
}

/** The PDFs a note links to, or embeds, each once. */
export function notePdfs(doc: NodeViewProps["editor"]["state"]["doc"]): PdfAttachment[] {
  const found = new Map<string, string>();
  doc.descendants((child) => {
    if (child.isText) {
      const href = child.marks.find((mark) => mark.type.name === "link")?.attrs.href as string | undefined;
      if (isAttachmentHref(href) && isPdfUrl(href) && !found.has(href)) found.set(href, pdfTitle(href, child.text));
    } else if (child.type.name === "pdf") {
      const block = parsePdfBlock(String(child.attrs.data ?? ""));
      if (block.kind === "pdf" && !found.has(block.data.src)) found.set(block.data.src, pdfTitle(block.data.src, block.data.title));
    }
    return true;
  });
  return [...found].map(([href, label]) => ({ href, label }));
}
