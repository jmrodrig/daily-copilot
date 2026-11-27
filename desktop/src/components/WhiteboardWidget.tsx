import { NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type NodeViewProps } from "@tiptap/react";
import { useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";

import { Segment, ToolIcon } from "./markupUi";
import {
  guideOffsets,
  mediaWidth,
  nearestWidth,
  snapWidths,
  WhiteboardBlock,
  widthLabel,
} from "./noteFormatting";
import {
  DEFAULT_WHITEBOARD_HEIGHT,
  MAX_WHITEBOARD_HEIGHT,
  MIN_WHITEBOARD_HEIGHT,
  parseWhiteboard,
  serializeWhiteboard,
  type WhiteboardDoc,
  type WhiteboardLayout,
} from "./whiteboard";
import WhiteboardView from "./WhiteboardView";

/** The square-cornered arrows of a fullscreen button, out or in, in a 16 × 16 box. */
export const EXPAND_ICON = "M9.5 2.5h4v4 M13.5 2.5L9 7 M6.5 13.5h-4v-4 M2.5 13.5L7 9";
export const COLLAPSE_ICON = "M13.5 6.5h-4v-4 M9.5 6.5L14 2 M2.5 9.5h4v4 M6.5 9.5L2 14";
const TRASH_ICON = "M2.5 4.5h11 M6 4.5V3h4v1.5 M4 4.5l.7 9h6.6l.7-9 M6.8 7v4.5 M9.2 7v4.5";

const clampHeight = (h: number) => Math.round(Math.min(MAX_WHITEBOARD_HEIGHT, Math.max(MIN_WHITEBOARD_HEIGHT, h)));

const SIDE_HANDLE_CLASS =
  "absolute top-1/2 z-10 h-10 w-2 -translate-y-1/2 cursor-ew-resize rounded-full border border-background bg-accent transition-opacity duration-150 print:hidden";

/**
 * A whiteboard embedded in a note: the board, at a configurable width & height in the text column (default 520px,
 * height clamped 200px–960px, snap-width matching images/tables/illustrations), which can go fullscreen (and back,
 * with Escape or the same button). While it's fullscreen, its place in the note says so, so only one copy is ever
 * edited. Saved dimensions live in `layout` in the whiteboard JSON and are honored in both draft and published views.
 */
export function WhiteboardFrame({
  value,
  onChange,
  editable,
  compact = false,
  spaceId,
  onSave,
  onRemove,
  selected = false,
}: {
  value: string;
  onChange?: (json: string) => void;
  editable: boolean;
  compact?: boolean;
  spaceId?: number;
  onSave?: () => void;
  onRemove?: () => void;
  selected?: boolean;
}) {
  const [fullscreen, setFullscreen] = useState(false);
  const doc = useMemo(() => parseWhiteboard(value), [value]);

  const columnRef = useRef<HTMLDivElement>(null);
  const mediaRef = useRef<HTMLDivElement>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [snaps, setSnaps] = useState<number[]>([]);
  const [dragHeight, setDragHeight] = useState<number | null>(null);

  const savedWidth = doc.layout?.width ?? 100;
  const savedHeight = doc.layout?.height ?? DEFAULT_WHITEBOARD_HEIGHT;

  const shownWidth = compact ? 100 : (dragWidth ?? savedWidth);
  const shownHeight = dragHeight ?? savedHeight;
  const canResize = editable && !compact && !!onChange && !fullscreen;

  function persistLayout(patch: Partial<WhiteboardLayout>) {
    if (!onChange) return;
    const latest = parseWhiteboard(value);
    const merged: WhiteboardLayout = { ...latest.layout, ...patch };
    const nextLayout: WhiteboardLayout = {};
    if (merged.width !== undefined && merged.width !== 100) nextLayout.width = merged.width;
    if (merged.height !== undefined) nextLayout.height = clampHeight(merged.height);
    const { layout: _prev, ...rest } = latest;
    const nextDoc: WhiteboardDoc = Object.keys(nextLayout).length > 0 ? { ...rest, layout: nextLayout } : rest;
    onChange(serializeWhiteboard(nextDoc));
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

  const controls = (full: boolean) => (
    <>
      <Segment on={false} label={full ? "Exit fullscreen (Esc)" : "Fullscreen"} onClick={() => setFullscreen(!full)}>
        <ToolIcon path={full ? COLLAPSE_ICON : EXPAND_ICON} />
      </Segment>
      {editable && onRemove && !full && (
        <Segment on={false} label="Remove the whiteboard from the note" onClick={onRemove}>
          <ToolIcon path={TRASH_ICON} />
        </Segment>
      )}
    </>
  );

  const board = (full: boolean) => (
    <WhiteboardView
      value={value}
      onChange={onChange}
      editable={editable}
      spaceId={spaceId}
      onSave={onSave}
      captureWheel={full}
      autoFocus={full}
      onEscape={full ? () => setFullscreen(false) : undefined}
      toolbarEnd={controls(full)}
      className="h-full w-full"
    />
  );

  const showSideHandles = selected || dragWidth !== null;

  return (
    <div ref={columnRef} data-whiteboard-frame className="relative my-4 print:hidden">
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
        data-whiteboard-media
        className={`note-media group/wb relative ${dragWidth !== null ? "resizing" : ""}`}
        style={shownWidth !== 100 ? ({ "--media-scale": shownWidth / 100 } as CSSProperties) : undefined}
      >
        <div
          className={`whiteboard-frame relative overflow-hidden rounded-lg border ${
            selected ? "border-accent" : "border-border-default"
          }`}
          style={{ height: shownHeight }}
        >
          {fullscreen ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 bg-surface-raised text-[15px] text-text-muted">
              The whiteboard is open fullscreen.
              <button type="button" className="btn" onClick={() => setFullscreen(false)}>
                Back to the note
              </button>
            </div>
          ) : (
            board(false)
          )}
        </div>
        {canResize && (
          <>
            <span
              data-resize-handle="left"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize from the left"
              onPointerDown={(e) => startWidthResize(e, -1)}
              className={`${SIDE_HANDLE_CLASS} -left-1 ${
                showSideHandles ? "opacity-100" : "opacity-0 group-hover/wb:opacity-100"
              }`}
            />
            <span
              data-resize-handle="right"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize from the right"
              onPointerDown={(e) => startWidthResize(e, 1)}
              className={`${SIDE_HANDLE_CLASS} -right-1 ${
                showSideHandles ? "opacity-100" : "opacity-0 group-hover/wb:opacity-100"
              }`}
            />
            <div
              data-resize-handle="height"
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize whiteboard height"
              onPointerDown={startHeightResize}
              className="group/hhandle absolute inset-x-4 -bottom-1.5 z-10 flex h-3.5 cursor-ns-resize items-center justify-center print:hidden"
            >
              <span
                className={`h-1 w-12 rounded-full transition-colors ${
                  dragHeight !== null
                    ? "bg-accent"
                    : "bg-text-muted/45 group-hover/hhandle:bg-accent group-hover/wb:bg-text-muted/75"
                }`}
              />
            </div>
          </>
        )}
        {dragWidth !== null && <span className="media-width-label">{widthLabel(dragWidth)}</span>}
        {dragHeight !== null && <span className="media-width-label">{dragHeight}px</span>}
      </div>
      {fullscreen &&
        createPortal(
          <div role="dialog" aria-modal aria-label="Whiteboard" className="fixed inset-0 z-50 flex flex-col bg-background">
            {board(true)}
          </div>,
          document.body,
        )}
    </div>
  );
}

type WhiteboardOptions = {
  /** The space files inserted on the board are uploaded to. */
  spaceId?: number;
  /** Ctrl/Cmd+S on the board: the editor never hears it. */
  onSave?: () => void;
};

/**
 * The embedded whiteboard node (see noteFormatting) shown as a live board. The board owns its events (pointers, keys,
 * drops and pastes), so the editor neither selects nor types on them; each finished edit is written back into the
 * node's `data`, so it's saved with the note's markdown.
 */
export const WhiteboardNode = WhiteboardBlock.extend<WhiteboardOptions>({
  addOptions() {
    return { spaceId: undefined, onSave: undefined };
  },
  addNodeView() {
    return ReactNodeViewRenderer(WhiteboardNodeView, { stopEvent: () => true });
  },
});

function WhiteboardNodeView({ node, editor, extension, selected, updateAttributes, deleteNode }: NodeViewProps) {
  const options = extension.options as WhiteboardOptions;
  const editable = useEditorState({ editor, selector: ({ editor: e }) => e.isEditable });
  const data = typeof node.attrs.data === "string" ? node.attrs.data : "";
  return (
    <NodeViewWrapper className="whiteboard-node">
      <WhiteboardFrame
        value={data}
        onChange={(json) => {
          if (json !== data) updateAttributes({ data: json });
        }}
        editable={editable}
        spaceId={options.spaceId}
        onSave={options.onSave}
        onRemove={deleteNode}
        selected={selected}
      />
    </NodeViewWrapper>
  );
}
