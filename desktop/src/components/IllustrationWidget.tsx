import { NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type NodeViewProps } from "@tiptap/react";
import { useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";

import { IllustrationCard } from "../illustrations/overlay/IllustrationCard";
import {
  parseIllustrationScene,
  serializeIllustrationScene,
  type IllustrationLayout,
  type IllustrationScene,
} from "../illustrations/schema/scene";
import {
  guideOffsets,
  IllustrationBlock,
  mediaWidth,
  nearestWidth,
  snapWidths,
  widthLabel,
} from "./noteFormatting";

export const DEFAULT_ILLUSTRATION_HEIGHT = 390;
export const COMPACT_ILLUSTRATION_HEIGHT = 260;
export const MIN_ILLUSTRATION_HEIGHT = 180;
export const MAX_ILLUSTRATION_HEIGHT = 900;

const clampHeight = (h: number) => Math.round(Math.min(MAX_ILLUSTRATION_HEIGHT, Math.max(MIN_ILLUSTRATION_HEIGHT, h)));

const SIDE_HANDLE_CLASS =
  "absolute top-1/2 z-10 h-10 w-2 -translate-y-1/2 cursor-ew-resize rounded-full border border-background bg-accent transition-opacity duration-150 print:hidden";

/**
 * Renders a ```illustration fenced JSON block inside a note (read-only or draft editor).
 * - Hides header & footer chrome by default (`defaultChromeVisible={false}`) for clean note reading.
 * - Honors `scene.layout` (`width`, `height`, `showChrome`) in both editable and read-only views.
 * - While editable, provides left/right snap-width handles (matching images & tables) and a bottom height drag handle
 *   (`180px`–`900px`), persisting updates back into `scene.layout` via `onChange`.
 */
export function IllustrationBlockView({
  value,
  editable,
  compact = false,
  selected = false,
  onChange,
  onRemove,
}: {
  value: string;
  editable: boolean;
  compact?: boolean;
  selected?: boolean;
  onChange?: (json: string) => void;
  onRemove?: () => void;
}) {
  const parsed = useMemo(() => parseIllustrationScene(value), [value]);
  const [showRaw, setShowRaw] = useState(false);

  const columnRef = useRef<HTMLDivElement>(null);
  const mediaRef = useRef<HTMLDivElement>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [snaps, setSnaps] = useState<number[]>([]);
  const [dragHeight, setDragHeight] = useState<number | null>(null);

  if (!parsed.ok) {
    return (
      <div
        data-illustration-frame
        className={`my-4 rounded-xl border bg-surface-raised p-3 text-xs ${selected ? "border-accent" : "border-border-default"}`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-accent-soft">Invalid technical illustration JSON</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowRaw((v) => !v)}
              className="rounded border border-border-default px-2 py-0.5 text-[11px] text-text-secondary hover:bg-surface-hover hover:text-text-primary"
            >
              {showRaw ? "Hide raw JSON" : "Show raw JSON"}
            </button>
            {editable && onRemove && (
              <button
                type="button"
                onClick={onRemove}
                className="rounded border border-red-500/40 px-2 py-0.5 text-[11px] text-red-400 hover:bg-red-500/10"
              >
                Remove
              </button>
            )}
          </div>
        </div>
        <p className="mt-1 text-text-muted">{parsed.error}</p>
        {showRaw && (
          <pre className="mt-2 max-h-56 overflow-auto rounded border border-border-default bg-background p-2 font-mono text-[11px] text-text-secondary">
            {value}
          </pre>
        )}
      </div>
    );
  }

  const scene = parsed.scene;
  const savedWidth = scene.layout?.width ?? 100;
  const savedHeight = scene.layout?.height ?? (compact ? COMPACT_ILLUSTRATION_HEIGHT : DEFAULT_ILLUSTRATION_HEIGHT);
  const savedShowChrome = scene.layout?.showChrome ?? false;

  const shownWidth = compact ? 100 : (dragWidth ?? savedWidth);
  const shownHeight = dragHeight ?? savedHeight;
  const canResize = editable && !compact && !!onChange;

  function persistLayout(patch: Partial<IllustrationLayout>) {
    if (!onChange) return;
    const merged: IllustrationLayout = { ...scene.layout, ...patch };
    const nextLayout: IllustrationLayout = {};
    if (merged.width !== undefined && merged.width !== 100) nextLayout.width = merged.width;
    if (merged.height !== undefined) nextLayout.height = clampHeight(merged.height);
    if (merged.showChrome === true) nextLayout.showChrome = true;
    const { layout: _prev, ...rest } = scene;
    const nextScene: IllustrationScene = Object.keys(nextLayout).length > 0 ? { ...rest, layout: nextLayout } : rest;
    onChange(serializeIllustrationScene(nextScene));
  }

  function startWidthResize(event: ReactPointerEvent, side: -1 | 1) {
    if (!canResize) return;
    const column = columnRef.current?.getBoundingClientRect().width;
    const canvas = columnRef.current?.closest(".note-body")?.clientWidth;
    const start = mediaRef.current?.getBoundingClientRect().width;
    if (!column || !canvas || !start) return;
    event.preventDefault();
    event.stopPropagation();
    const widths = snapWidths(column, canvas);
    setSnaps(widths);
    setDragWidth(savedWidth);
    const startX = event.clientX;
    let snapped = savedWidth;
    // Centered in the note column, so each edge moves by the drag and total width changes by twice it.
    const move = (e: PointerEvent) => {
      snapped = nearestWidth(((start + side * 2 * (e.clientX - startX)) / column) * 100, widths, (canvas / column) * 100);
      setDragWidth(snapped);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setDragWidth(null);
      if (snapped !== savedWidth) persistLayout({ width: mediaWidth(snapped) ?? undefined });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  function startHeightResize(event: ReactPointerEvent) {
    if (!canResize) return;
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const start = shownHeight;
    let current = start;
    setDragHeight(start);
    const move = (e: PointerEvent) => {
      current = clampHeight(start + e.clientY - startY);
      setDragHeight(current);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setDragHeight(null);
      if (current !== start) persistLayout({ height: current });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  const showSideHandles = selected || dragWidth !== null;

  return (
    <div ref={columnRef} data-illustration-frame className="relative my-4">
      {canResize && (
        <span aria-hidden className={`media-guides ${dragWidth === null ? "" : "dragging"}`}>
          {snaps.flatMap((w) =>
            guideOffsets(w).map((left) => (
              <span key={`${w}-${left}`} className={`media-guide ${w === shownWidth ? "on" : ""}`} style={{ left }} />
            )),
          )}
        </span>
      )}
      <div
        ref={mediaRef}
        data-illustration-media
        className={`note-media group/il relative ${dragWidth !== null ? "resizing" : ""}`}
        style={shownWidth !== 100 ? ({ "--media-scale": shownWidth / 100 } as CSSProperties) : undefined}
      >
        <IllustrationCard
          scene={scene}
          compact={compact}
          defaultChromeVisible={savedShowChrome}
          chromeVisible={editable && onChange ? savedShowChrome : undefined}
          onChromeVisibleChange={editable && onChange ? (v) => persistLayout({ showChrome: v || undefined }) : undefined}
          chromeToggleable={true}
          stageHeight={shownHeight}
          allowMarkup={editable}
          editable={editable}
          selected={selected}
          onRemove={onRemove}
          className="my-0"
        />
        {canResize && (
          <>
            <span
              data-resize-handle="left"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize from the left"
              onPointerDown={(e) => startWidthResize(e, -1)}
              className={`${SIDE_HANDLE_CLASS} -left-1 ${
                showSideHandles ? "opacity-100" : "opacity-0 group-hover/il:opacity-100"
              }`}
            />
            <span
              data-resize-handle="right"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize from the right"
              onPointerDown={(e) => startWidthResize(e, 1)}
              className={`${SIDE_HANDLE_CLASS} -right-1 ${
                showSideHandles ? "opacity-100" : "opacity-0 group-hover/il:opacity-100"
              }`}
            />
            <div
              data-resize-handle="height"
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize illustration height"
              onPointerDown={startHeightResize}
              className="group/hhandle absolute inset-x-4 -bottom-1.5 z-10 flex h-3.5 cursor-ns-resize items-center justify-center print:hidden"
            >
              <span
                className={`h-1 w-12 rounded-full transition-colors ${
                  dragHeight !== null
                    ? "bg-accent"
                    : "bg-text-muted/45 group-hover/hhandle:bg-accent group-hover/il:bg-text-muted/75"
                }`}
              />
            </div>
          </>
        )}
        {dragWidth !== null && <span className="media-width-label">{widthLabel(dragWidth)}</span>}
        {dragHeight !== null && <span className="media-width-label">{dragHeight}px</span>}
      </div>
    </div>
  );
}

/**
 * TipTap node extension for ```illustration blocks in notes (see `IllustrationBlock` in `noteFormatting.ts`).
 * Owns its own pointer/keyboard events so zooming/panning/resizing never disturbs ProseMirror text selection.
 */
export const IllustrationNode = IllustrationBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(IllustrationNodeView, { stopEvent: () => true });
  },
});

function IllustrationNodeView({ node, editor, selected, updateAttributes, deleteNode }: NodeViewProps) {
  const editable = useEditorState({ editor, selector: ({ editor: e }) => e.isEditable });
  const data = typeof node.attrs.data === "string" ? node.attrs.data : "";
  return (
    <NodeViewWrapper className="illustration-node">
      <IllustrationBlockView
        value={data}
        editable={editable}
        selected={selected}
        onChange={(json) => {
          if (json !== data) updateAttributes({ data: json });
        }}
        onRemove={deleteNode}
      />
    </NodeViewWrapper>
  );
}
