import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { getJson } from "../lib/api";
import { CommentPin, drawStrokes, markupUrlOf, strokesByPage, type Comment, type MediaMarkup, type Stroke } from "./MediaLightbox";

/** Where the image is in its positioned box, in CSS pixels, and its natural size. */
type Placement = { left: number; top: number; width: number; height: number; naturalWidth: number; naturalHeight: number };

/**
 * A stored image's markup (see MediaLightbox), shown inline over it in a note: its strokes on a canvas laid exactly
 * over the `<img>`, the erasers' cutouts rubbing out only the ink, and its comments as pins that open to read. The
 * sidecar is fetched again whenever `version` changes, so the overlay catches up once the lightbox saves. It takes
 * no pointer events but the pins', so the image under it still clicks, drags and selects as before.
 */
export default function MarkupOverlay({ src, image, version = 0 }: { src: string; image: RefObject<HTMLImageElement | null>; version?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const markupUrl = markupUrlOf(src);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [comments, setComments] = useState<Comment[]>([]);
  const [placement, setPlacement] = useState<Placement | null>(null);

  // The sidecar: the image's strokes are page 0's. One that won't load just shows no markup.
  useEffect(() => {
    if (!markupUrl) return;
    const controller = new AbortController();
    getJson<MediaMarkup>(markupUrl, controller.signal).then(
      (markup) => {
        setStrokes(strokesByPage(markup).get(0) ?? []);
        setComments(markup.comments.filter((c) => c.page === 0).map((c) => ({ ...c, isExpanded: false })));
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [markupUrl, version]);

  // The image's box, followed as it loads and is resized (the note's width, or its own resize handles).
  useEffect(() => {
    const img = image.current;
    if (!img) return;
    const measure = () => {
      if (!img.naturalWidth || !img.naturalHeight) return setPlacement(null);
      setPlacement({
        left: img.offsetLeft,
        top: img.offsetTop,
        width: img.offsetWidth,
        height: img.offsetHeight,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
      });
    };
    measure();
    img.addEventListener("load", measure);
    const observer = new ResizeObserver(measure);
    observer.observe(img);
    return () => {
      img.removeEventListener("load", measure);
      observer.disconnect();
    };
  }, [image, src]);

  const hasMarkup = strokes.length > 0 || comments.length > 0;
  const scale = placement ? placement.width / placement.naturalWidth : 1;
  const canvasWidth = placement ? Math.max(1, Math.round(placement.width * window.devicePixelRatio)) : 0;
  const canvasHeight = placement ? Math.max(1, Math.round(placement.height * window.devicePixelRatio)) : 0;

  // The strokes, in image pixels, scaled to the canvas: redrawn whole when they or the image's size change.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context || !placement) return;
    context.resetTransform();
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.scale(canvas.width / placement.naturalWidth, canvas.height / placement.naturalHeight);
    drawStrokes(context, strokes);
  }, [strokes, placement, canvasWidth, canvasHeight]);

  if (!markupUrl || !placement || !hasMarkup) return null;
  return (
    <span
      data-markup-overlay
      aria-hidden={comments.length ? undefined : true}
      className="pointer-events-none absolute block print:hidden"
      style={{ left: placement.left, top: placement.top, width: placement.width, height: placement.height }}
    >
      {strokes.length > 0 && <canvas ref={canvasRef} width={canvasWidth} height={canvasHeight} className="absolute inset-0 m-0 block h-full w-full" />}
      {/* In image pixels, like the lightbox's, scaled to the image as shown; each pin scales back to its own size. */}
      <span
        className="absolute left-0 top-0 block"
        style={{ width: placement.naturalWidth, height: placement.naturalHeight, transform: `scale(${scale})`, transformOrigin: "0 0" }}
      >
        {comments.map((c) => (
          <span key={c.id} className="pointer-events-auto">
            <CommentPin
              comment={c}
              zoom={scale}
              editable={false}
              onToggle={() => setComments((all) => all.map((o) => (o.id === c.id ? { ...o, isExpanded: !o.isExpanded } : o)))}
              onSave={() => undefined}
              onDelete={() => undefined}
            />
          </span>
        ))}
      </span>
    </span>
  );
}
