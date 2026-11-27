import { format } from "d3-format";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import Popover from "../../components/Popover";
import { insertIllustrationIntoNote, pinIllustrationToWhiteboard } from "../../lib/chat";
import {
  EXAGGERATION_MODES,
  hasExaggeration,
  resolveExaggerationFactor,
  type ExaggerationMode,
} from "../engine/exaggeration";
import {
  downloadIllustrationPng,
  downloadIllustrationSvg,
} from "../export/exportIllustration";
import {
  formatIllustrationMarkdownBlock,
  type IllustrationScene,
} from "../schema/scene";
import {
  IllustrationStage,
  type CursorReadout,
  type HoverTarget,
  type IllustrationStageHandle,
} from "../svg/IllustrationStage";
import { HoverTooltip } from "./HoverTooltip";
import { IllustrationMarkupModal } from "./IllustrationMarkupModal";
import { ScaleBar } from "./ScaleBar";

const coordFmt = format(".4~g");

export interface IllustrationCardProps {
  scene: IllustrationScene;
  /** Compact layout for the narrow Co-Pilot chat drawer. */
  compact?: boolean;
  /** Whether header controls bar is visible by default when not fullscreen (true in chat, false in notes). */
  defaultChromeVisible?: boolean;
  /** Controlled visibility of header controls bar when not fullscreen. */
  chromeVisible?: boolean;
  /** Called when the user toggles Show/Hide controls. */
  onChromeVisibleChange?: (visible: boolean) => void;
  /** Whether to show Show/Hide controls toggles (false by default). */
  chromeToggleable?: boolean;
  /** Explicit inline stage height in pixels (e.g. from note resize handle). */
  stageHeight?: number;
  /** Whether Markup & Revise is allowed (false in published/read-only views). */
  allowMarkup?: boolean;
  /** Whether the Insert dropdown is shown (true in Co-Pilot Chat only). */
  allowInsert?: boolean;
  /** Whether the parent container is an editable note widget (shows Remove option). */
  editable?: boolean;
  /** Selected ring when focused inside TipTap note editor. */
  selected?: boolean;
  onRemove?: () => void;
  /** Render directly in fullscreen mode (e.g. when opening a pinned whiteboard vector). */
  initialFullscreen?: boolean;
  onCloseFullscreen?: () => void;
  /** Optional class override on the outer card container (e.g. "my-0" when wrapped in a note resize box). */
  className?: string;
}

/**
 * Layer 4 HTML/CSS Overlay Shell wrapping `<IllustrationStage>`:
 * - Clean presentation: no title/units/subtitle header block and no legend/readouts footer bar.
 * - Compact controls bar: optional exaggeration toggle, Fit to window, Markup & Revise (when `allowMarkup`),
 *   Insert menu (when `allowInsert`, Chat only), Export menu (SVG current/print-light, PNG 2×/3×),
 *   Remove (when editable without Insert), Hide controls toggle (notes), and Expand fullscreen.
 * - Stage + `pointer-events: none` corner HUD (exaggeration badge, ScaleBar, cursor world coords, HoverTooltip).
 * - When inline controls bar is hidden (default in Notes), renders a sleek top-right hover action bar.
 */
export function IllustrationCard({
  scene,
  compact = false,
  defaultChromeVisible = true,
  chromeVisible,
  onChromeVisibleChange,
  chromeToggleable = false,
  stageHeight,
  allowMarkup = true,
  allowInsert = false,
  editable = false,
  selected = false,
  onRemove,
  initialFullscreen = false,
  onCloseFullscreen,
  className = "",
}: IllustrationCardProps) {
  const showExag = useMemo(() => hasExaggeration(scene), [scene]);
  const [exagMode, setExagMode] = useState<ExaggerationMode>("auto");
  const exaggerationFactor = useMemo(
    () => (showExag ? resolveExaggerationFactor(scene, exagMode) : 1),
    [scene, showExag, exagMode],
  );

  const [internalChromeVisible, setInternalChromeVisible] = useState(defaultChromeVisible);
  const isControlledChrome = chromeVisible !== undefined;
  const effectiveChromeVisible = isControlledChrome ? chromeVisible : internalChromeVisible;

  useEffect(() => {
    if (!isControlledChrome) setInternalChromeVisible(defaultChromeVisible);
  }, [defaultChromeVisible, isControlledChrome]);

  const handleChromeChange = useCallback(
    (next: boolean) => {
      if (!isControlledChrome) setInternalChromeVisible(next);
      onChromeVisibleChange?.(next);
    },
    [isControlledChrome, onChromeVisibleChange],
  );

  const [fullscreen, setFullscreen] = useState(initialFullscreen);
  const [markupOpen, setMarkupOpen] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const feedbackTimer = useRef<number | null>(null);

  const flash = useCallback((msg: string) => {
    setFeedback(msg);
    if (feedbackTimer.current !== null) window.clearTimeout(feedbackTimer.current);
    feedbackTimer.current = window.setTimeout(() => setFeedback(null), 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimer.current !== null) window.clearTimeout(feedbackTimer.current);
    };
  }, []);

  const closeFull = useCallback(() => {
    setFullscreen(false);
    onCloseFullscreen?.();
  }, [onCloseFullscreen]);

  // Close fullscreen on Escape (capture phase so parent widgets like WhiteboardView don't swallow Escape first)
  useEffect(() => {
    if (!fullscreen || markupOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeFull();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [fullscreen, markupOpen, closeFull]);

  const handleInsertNote = () => {
    const ok = insertIllustrationIntoNote(scene);
    flash(ok ? "Inserted into open note" : "Open a draft note to insert");
  };

  const handlePinWhiteboard = () => {
    const ok = pinIllustrationToWhiteboard(scene);
    flash(ok ? "Pinned to whiteboard" : "Open a draft whiteboard to pin");
  };

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(formatIllustrationMarkdownBlock(scene));
      flash("Copied markdown block");
    } catch {
      flash("Could not copy to clipboard");
    }
  };

  const body = (isFull: boolean) => (
    <IllustrationCardSurface
      scene={scene}
      compact={compact && !isFull}
      isFull={isFull}
      showChrome={isFull || effectiveChromeVisible}
      chromeToggleable={!isFull && chromeToggleable}
      onToggleChrome={() => handleChromeChange(!effectiveChromeVisible)}
      stageHeight={isFull ? undefined : stageHeight}
      className={isFull ? "" : className}
      allowMarkup={allowMarkup}
      allowInsert={allowInsert}
      editable={editable}
      selected={selected}
      showExag={showExag}
      exagMode={exagMode}
      exaggerationFactor={exaggerationFactor}
      onExagMode={setExagMode}
      feedback={feedback}
      onOpenMarkup={() => setMarkupOpen(true)}
      onToggleFullscreen={() => (isFull ? closeFull() : setFullscreen(true))}
      onInsertNote={handleInsertNote}
      onPinWhiteboard={handlePinWhiteboard}
      onCopyMarkdown={() => void handleCopyMarkdown()}
      onRemove={onRemove}
      onFlash={flash}
    />
  );

  return (
    <>
      {!initialFullscreen && body(false)}
      {fullscreen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Technical illustration: ${scene.title}`}
            className="fixed inset-0 z-50 flex flex-col bg-background/95 p-4 backdrop-blur-sm"
          >
            <div className="flex min-h-0 flex-1 flex-col">{body(true)}</div>
          </div>,
          document.body,
        )}
      {allowMarkup && markupOpen && (
        <IllustrationMarkupModal
          scene={scene}
          exaggerationFactor={exaggerationFactor}
          onClose={() => setMarkupOpen(false)}
        />
      )}
    </>
  );
}

function IllustrationCardSurface({
  scene,
  compact,
  isFull,
  showChrome,
  chromeToggleable,
  onToggleChrome,
  stageHeight,
  className,
  allowMarkup,
  allowInsert,
  editable,
  selected,
  showExag,
  exagMode,
  exaggerationFactor,
  onExagMode,
  feedback,
  onOpenMarkup,
  onToggleFullscreen,
  onInsertNote,
  onPinWhiteboard,
  onCopyMarkdown,
  onRemove,
  onFlash,
}: {
  scene: IllustrationScene;
  compact: boolean;
  isFull: boolean;
  showChrome: boolean;
  chromeToggleable: boolean;
  onToggleChrome: () => void;
  stageHeight?: number;
  className: string;
  allowMarkup: boolean;
  allowInsert: boolean;
  editable: boolean;
  selected: boolean;
  showExag: boolean;
  exagMode: ExaggerationMode;
  exaggerationFactor: number;
  onExagMode: (mode: ExaggerationMode) => void;
  feedback: string | null;
  onOpenMarkup: () => void;
  onToggleFullscreen: () => void;
  onInsertNote: () => void;
  onPinWhiteboard: () => void;
  onCopyMarkdown: () => void;
  onRemove?: () => void;
  onFlash: (msg: string) => void;
}) {
  const stageHandleRef = useRef<IllustrationStageHandle>(null);
  const stageBoxRef = useRef<HTMLDivElement>(null);
  const [stageDims, setStageDims] = useState({ width: 640, height: 320 });
  const [pxPerUnit, setPxPerUnit] = useState(1);
  const [cursor, setCursor] = useState<CursorReadout | null>(null);
  const [hoverTarget, setHoverTarget] = useState<HoverTarget | null>(null);

  const [actionsMenu, setActionsMenu] = useState(false);
  const actionsBtnRef = useRef<HTMLButtonElement>(null);
  const [exportMenu, setExportMenu] = useState(false);
  const exportBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const el = stageBoxRef.current;
    if (!el) return;
    const update = () => setStageDims({ width: el.clientWidth, height: el.clientHeight });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    update();
    return () => ro.disconnect();
  }, []);

  const handleZoomChange = useCallback((_k: number, pxu: number) => {
    setPxPerUnit(pxu);
  }, []);

  const runExport = async (kind: "svg-current" | "svg-light" | "png-2x" | "png-3x") => {
    setExportMenu(false);
    const svg = stageHandleRef.current?.getSvgElement();
    if (!svg) return;
    try {
      if (kind === "svg-current") downloadIllustrationSvg(svg, scene.title, "current");
      else if (kind === "svg-light") downloadIllustrationSvg(svg, scene.title, "light");
      else if (kind === "png-2x") await downloadIllustrationPng(svg, scene.title, 2, "current");
      else await downloadIllustrationPng(svg, scene.title, 3, "current");
      onFlash("Export downloaded");
    } catch {
      onFlash("Export failed");
    }
  };

  const ctrlBtn = `inline-flex h-7 items-center justify-center gap-1 rounded-md border border-border-default bg-surface-panel ${
    compact && showExag ? "px-1.5" : "px-2"
  } text-[11px] font-medium text-text-secondary transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:border-accent`;

  const hoverBtn =
    "inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-1 focus-visible:ring-accent";

  return (
    <div
      data-illustration-card={scene.id}
      data-illustration-chrome={showChrome ? "visible" : "hidden"}
      className={`eng-illustration-card flex flex-col overflow-hidden rounded-xl border bg-surface-raised ${
        isFull ? "h-full w-full" : className || (compact ? "my-2" : "my-4")
      } ${selected ? "border-accent ring-1 ring-accent/40" : "border-border-default"}`}
    >
      {/* Compact action controls bar (shown in chat, fullscreen, or when toggled visible in a note) */}
      {showChrome && (
        <div
          data-illustration-header
          className="flex flex-wrap items-center justify-end gap-1 border-b border-border-default bg-surface-panel px-2.5 py-1.5 print:hidden"
        >
          {showExag && (
            <div
              role="group"
              aria-label="Exaggeration scale"
              className="mr-auto flex items-center overflow-hidden rounded-md border border-border-default bg-surface-panel"
            >
              {EXAGGERATION_MODES.map((m) => {
                const active = exagMode === m.mode;
                return (
                  <button
                    key={m.mode}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onExagMode(m.mode)}
                    title={
                      m.mode === "auto"
                        ? `Auto (${resolveExaggerationFactor(scene, "auto")}×)`
                        : `Exaggeration ${m.label}`
                    }
                    className={`eng-mono h-7 px-1.5 text-[11px] transition-colors ${
                      active
                        ? "bg-accent/20 font-semibold text-accent-soft"
                        : "text-text-muted hover:bg-surface-hover hover:text-text-primary"
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          )}

          {/* Fit to window */}
          <button
            type="button"
            aria-label="Fit to window"
            title="Fit to window"
            onClick={() => stageHandleRef.current?.fit()}
            className={ctrlBtn}
          >
            <FitWindowIcon />
            <span>{compact && showExag ? "Fit" : "Fit to window"}</span>
          </button>

          {/* Markup & Revise (hidden in Published/read-only mode) */}
          {allowMarkup && (
            <button
              type="button"
              aria-label="Markup & Revise"
              onClick={onOpenMarkup}
              title="Draw redlines and pin comments to revise with Co-Pilot"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-accent/60 bg-accent/15 px-2 text-[11px] font-semibold text-accent-soft transition-colors hover:bg-accent/25"
            >
              <MarkupPenIcon />
              <span>{compact ? "Markup" : "Markup & Revise"}</span>
            </button>
          )}

          {/* Insert menu (Co-Pilot Chat only) */}
          {allowInsert && (
            <>
              <button
                ref={actionsBtnRef}
                type="button"
                aria-haspopup="menu"
                aria-expanded={actionsMenu}
                onClick={() => setActionsMenu((o) => !o)}
                title="Insert or copy illustration"
                className={ctrlBtn}
              >
                <span>Insert</span>
                <ChevronIcon />
              </button>
              <Popover
                anchor={actionsBtnRef}
                open={actionsMenu}
                onClose={() => setActionsMenu(false)}
                label="Illustration actions"
                role="menu"
                align="end"
                className="w-52"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setActionsMenu(false);
                    onInsertNote();
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-text-primary hover:bg-surface-hover"
                >
                  Insert into open note
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setActionsMenu(false);
                    onPinWhiteboard();
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-text-primary hover:bg-surface-hover"
                >
                  Pin to whiteboard
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setActionsMenu(false);
                    onCopyMarkdown();
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-text-primary hover:bg-surface-hover"
                >
                  Copy markdown block
                </button>
              </Popover>
            </>
          )}

          {/* Export menu trigger */}
          <button
            ref={exportBtnRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={exportMenu}
            onClick={() => setExportMenu((o) => !o)}
            title="Export SVG or PNG"
            className={ctrlBtn}
          >
            <span>Export</span>
            <ChevronIcon />
          </button>

          {/* Hide controls toggle (when toggled open inside a note) */}
          {chromeToggleable && (
            <button
              type="button"
              aria-label="Hide controls"
              title="Hide toolbar controls"
              onClick={onToggleChrome}
              className={ctrlBtn}
            >
              <ControlsToggleIcon open={true} />
              <span>Hide controls</span>
            </button>
          )}

          {/* Remove button (editable note widget when Insert dropdown is absent) */}
          {editable && onRemove && !isFull && !allowInsert && (
            <button
              type="button"
              aria-label="Remove illustration"
              title="Remove illustration"
              onClick={onRemove}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border-default bg-surface-panel text-text-muted transition-colors hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-400 focus:outline-none focus-visible:border-red-400"
            >
              <TrashSmallIcon />
            </button>
          )}

          {/* Expand / Collapse fullscreen */}
          <button
            type="button"
            aria-label={isFull ? "Close fullscreen" : "Expand fullscreen"}
            title={isFull ? "Close fullscreen (Esc)" : "Expand fullscreen"}
            onClick={onToggleFullscreen}
            className={ctrlBtn}
          >
            <ExpandIcon collapse={isFull} />
          </button>
        </div>
      )}

      {/* Shared Export popover (anchored to either header Export button or compact hover-bar Export button) */}
      <Popover
        anchor={exportBtnRef}
        open={exportMenu}
        onClose={() => setExportMenu(false)}
        label="Export illustration"
        role="menu"
        align="end"
        className="w-56"
      >
        <button
          type="button"
          role="menuitem"
          onClick={() => void runExport("svg-current")}
          className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-text-primary hover:bg-surface-hover"
        >
          <span>Download SVG</span>
          <span className="font-mono text-[10px] text-text-muted">Current</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => void runExport("svg-light")}
          className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-text-primary hover:bg-surface-hover"
        >
          <span>Download SVG (Print/Light)</span>
          <span className="font-mono text-[10px] text-text-muted">Light</span>
        </button>
        <div className="my-1 h-px bg-border-default" />
        <button
          type="button"
          role="menuitem"
          onClick={() => void runExport("png-2x")}
          className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-text-primary hover:bg-surface-hover"
        >
          <span>Download PNG (2×)</span>
          <span className="font-mono text-[10px] text-text-muted">HiDPI</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => void runExport("png-3x")}
          className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-text-primary hover:bg-surface-hover"
        >
          <span>Download PNG (3×)</span>
          <span className="font-mono text-[10px] text-text-muted">Print</span>
        </button>
      </Popover>

      {/* Interactive SVG Stage + pointer-events-none Corner HUD */}
      <div
        ref={stageBoxRef}
        className={`group/stage relative w-full overflow-hidden ${
          isFull ? "min-h-0 flex-1" : !stageHeight ? (compact ? "h-[260px]" : "h-[390px]") : ""
        }`}
        style={!isFull && stageHeight ? { height: stageHeight } : undefined}
      >
        <IllustrationStage
          ref={stageHandleRef}
          scene={scene}
          exaggerationFactor={exaggerationFactor}
          interactive={true}
          captureWheel={isFull}
          onZoomChange={handleZoomChange}
          onCursorMove={setCursor}
          onHoverTarget={setHoverTarget}
        />

        {/* Sleek top-right hover action bar when inline header controls are hidden */}
        {!showChrome && (
          <div
            role="toolbar"
            aria-label="Illustration controls"
            data-illustration-hover-controls
            onPointerDown={(e) => e.stopPropagation()}
            className={`absolute right-2.5 top-2.5 z-10 flex max-w-[calc(100%-1.25rem)] flex-wrap items-center justify-end gap-0.5 rounded-lg border border-border-strong/90 bg-surface-panel/90 p-0.5 shadow-lg shadow-black/40 backdrop-blur-md transition-opacity duration-150 print:hidden ${
              exportMenu || selected ? "opacity-100" : "opacity-0 group-hover/stage:opacity-100 focus-within:opacity-100"
            }`}
          >
            {showExag && (
              <>
                <div
                  role="group"
                  aria-label="Exaggeration scale"
                  className="flex shrink-0 items-center overflow-hidden rounded-md border border-border-default/70 bg-background/50"
                >
                  {EXAGGERATION_MODES.map((m) => {
                    const active = exagMode === m.mode;
                    return (
                      <button
                        key={m.mode}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onExagMode(m.mode)}
                        title={
                          m.mode === "auto"
                            ? `Auto (${resolveExaggerationFactor(scene, "auto")}×)`
                            : `Exaggeration ${m.label}`
                        }
                        className={`eng-mono h-7 px-1.5 text-[11px] transition-colors ${
                          active
                            ? "bg-accent/20 font-semibold text-accent-soft"
                            : "text-text-muted hover:bg-surface-hover hover:text-text-primary"
                        }`}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
                <span aria-hidden className="mx-0.5 h-4 w-px bg-border-default" />
              </>
            )}
            {chromeToggleable && (
              <>
                <button
                  type="button"
                  aria-label="Show controls"
                  title="Show toolbar controls"
                  onClick={onToggleChrome}
                  className={hoverBtn}
                >
                  <ControlsToggleIcon open={false} />
                  <span>Show controls</span>
                </button>
                <span aria-hidden className="mx-0.5 h-4 w-px bg-border-default" />
              </>
            )}
            <button
              type="button"
              aria-label="Fit to window"
              title="Fit to window"
              onClick={() => stageHandleRef.current?.fit()}
              className={hoverBtn}
            >
              <FitWindowIcon />
              <span>Fit to window</span>
            </button>
            {allowMarkup && (
              <button
                type="button"
                aria-label="Markup & Revise"
                title="Draw redlines and pin comments to revise with Co-Pilot"
                onClick={onOpenMarkup}
                className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] font-semibold text-accent-soft transition-colors hover:bg-accent/20 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >
                <MarkupPenIcon />
                <span>Markup &amp; Revise</span>
              </button>
            )}
            <button
              ref={exportBtnRef}
              type="button"
              aria-label="Export"
              aria-haspopup="menu"
              aria-expanded={exportMenu}
              title="Export SVG or PNG"
              onClick={() => setExportMenu((o) => !o)}
              className={hoverBtn}
            >
              <span>Export</span>
              <ChevronIcon />
            </button>
            <button
              type="button"
              aria-label="Expand fullscreen"
              title="Expand fullscreen"
              onClick={onToggleFullscreen}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <ExpandIcon collapse={false} />
            </button>
            {editable && onRemove && (
              <>
                <span aria-hidden className="mx-0.5 h-4 w-px bg-border-default" />
                <button
                  type="button"
                  aria-label="Remove illustration"
                  title="Remove illustration"
                  onClick={onRemove}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-red-500/15 hover:text-red-400 focus:outline-none focus-visible:ring-1 focus-visible:ring-red-400"
                >
                  <TrashSmallIcon />
                </button>
              </>
            )}
          </div>
        )}

        {/* Corner HUD — strictly pointer-events: none so dragging/zooming passes straight to SVG */}
        <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-2.5">
          {/* Top-left / top-right pills */}
          <div className="flex items-start justify-between gap-2">
            {showExag && exaggerationFactor > 1 ? (
              <span className="eng-mono rounded border border-accent/40 bg-background/85 px-2 py-0.5 text-[11px] font-medium text-accent-soft backdrop-blur-sm">
                {scene.exaggeration?.label || "Exaggeration"} {exaggerationFactor}×
              </span>
            ) : (
              <span />
            )}
            {feedback && (
              <span
                role="status"
                className={`rounded-md border border-accent/50 bg-surface-raised/95 px-2.5 py-1 text-[11px] font-medium text-accent-soft shadow-lg ${
                  !showChrome ? "mt-9" : ""
                }`}
              >
                {feedback}
              </span>
            )}
          </div>

          {/* Bottom-left ScaleBar & Bottom-right cursor world coordinates */}
          <div className="flex items-end justify-between gap-2">
            <div>{scene.units && <ScaleBar pxPerUnit={pxPerUnit} units={scene.units} />}</div>
            {cursor && (
              <div
                data-testid="illustration-cursor-coords"
                className="eng-mono rounded border border-border-default/70 bg-background/80 px-2 py-0.5 text-[11px] text-text-secondary backdrop-blur-sm"
              >
                X {coordFmt(cursor.world[0])} · Y {coordFmt(cursor.world[1])}
                {scene.units ? ` ${scene.units}` : ""}
              </div>
            )}
          </div>
        </div>

        {/* Clamped HTML Hover Tooltip */}
        <HoverTooltip
          target={hoverTarget}
          units={scene.units}
          stageWidth={stageDims.width}
          stageHeight={stageDims.height}
        />
      </div>
    </div>
  );
}

function FitWindowIcon() {
  return (
    <svg aria-hidden width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 6V2.5H6 M10 2.5h3.5V6 M13.5 10v3.5H10 M6 13.5H2.5V10" />
    </svg>
  );
}

function MarkupPenIcon() {
  return (
    <svg aria-hidden width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10.5 2.5l3 3-8 8H2.5v-3z M8.5 4.5l3 3" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg aria-hidden width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="opacity-70">
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

function ExpandIcon({ collapse }: { collapse: boolean }) {
  return (
    <svg aria-hidden width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d={collapse ? "M13.5 6.5h-4v-4 M9.5 6.5L14 2 M2.5 9.5h4v4 M6.5 9.5L2 14" : "M9.5 2.5h4v4 M13.5 2.5L9 7 M6.5 13.5h-4v-4 M2.5 13.5L7 9"} />
    </svg>
  );
}

function ControlsToggleIcon({ open }: { open: boolean }) {
  return (
    <svg aria-hidden width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M2 5.5h12" />
      {open ? <path d="M5.5 9.5h5" /> : <path d="M5.5 9.5h5 M8 7.5v4" />}
    </svg>
  );
}

function TrashSmallIcon() {
  return (
    <svg aria-hidden width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 4.5h11 M6 4.5V3h4v1.5 M4 4.5l.7 9h6.6l.7-9 M6.8 7v4.5 M9.2 7v4.5" />
    </svg>
  );
}
