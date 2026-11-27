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
  type ReadoutTone,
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

const READOUT_TONE_CLASS: Record<ReadoutTone, string> = {
  neutral: "border-border-default bg-surface-panel text-text-primary",
  accent: "border-accent/50 bg-accent/[0.12] text-accent-soft",
  info: "border-[#6CB6EA]/45 bg-[#6CB6EA]/[0.10] text-[#6CB6EA]",
  warn: "border-[#EF6461]/50 bg-[#EF6461]/[0.12] text-[#EF6461]",
};

export interface IllustrationCardProps {
  scene: IllustrationScene;
  /** Compact layout for the narrow Co-Pilot chat drawer. */
  compact?: boolean;
  /** Whether header & footer chrome are visible by default when not fullscreen (true in chat, false in notes). */
  defaultChromeVisible?: boolean;
  /** Controlled visibility of header & footer chrome when not fullscreen. */
  chromeVisible?: boolean;
  /** Called when the user toggles Show/Hide details. */
  onChromeVisibleChange?: (visible: boolean) => void;
  /** Whether to show a "Hide details" toggle in the inline header (true in notes, false in chat). */
  chromeToggleable?: boolean;
  /** Explicit inline stage height in pixels (e.g. from note resize handle). */
  stageHeight?: number;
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
 * - Header controls: title, units badge, exaggeration toggle, zoom controls, Markup & Revise,
 *   Actions/Insert menu (`Insert into open note`, `Pin to whiteboard`, `Copy markdown block`),
 *   Export menu (SVG current/print-light, PNG 2×/3×), and Expand fullscreen.
 * - Stage + `pointer-events: none` corner HUD (exaggeration badge, ScaleBar, cursor world coords, HoverTooltip).
 * - Footer: auto-derived legend chips + scene readouts.
 * - When inline chrome is hidden (default in Notes), renders a sleek top-right hover action bar.
 */
export function IllustrationCard({
  scene,
  compact = false,
  defaultChromeVisible = true,
  chromeVisible,
  onChromeVisibleChange,
  chromeToggleable = false,
  stageHeight,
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

  const legendItems = useMemo(() => {
    const items: { key: string; label: string; color: string; dashed?: boolean }[] = [];
    if (scene.shapes.some((s) => s.role === "primary" || s.role === "section")) {
      items.push({ key: "primary", label: "Geometry", color: "var(--eng-primary)" });
    }
    if (scene.shapes.some((s) => s.role === "reference" || s.role === "construction" || s.role === "hidden")) {
      items.push({ key: "ref", label: "Reference", color: "var(--eng-ref)", dashed: true });
    }
    if (scene.datums?.length) {
      items.push({ key: "datum", label: "Datum", color: "var(--eng-datum)", dashed: true });
    }
    if (scene.vectors?.some((v) => v.role === "force")) {
      items.push({ key: "force", label: "Force", color: "var(--eng-amber)" });
    }
    if (scene.vectors?.some((v) => v.role === "reaction")) {
      items.push({ key: "reaction", label: "Reaction", color: "var(--eng-teal)" });
    }
    if (scene.vectors?.some((v) => v.role === "moment")) {
      items.push({ key: "moment", label: "Moment", color: "var(--eng-violet)" });
    }
    if (scene.vectors?.some((v) => v.role === "velocity")) {
      items.push({ key: "velocity", label: "Velocity", color: "var(--eng-blue)" });
    }
    if (scene.dimensions?.length) {
      items.push({ key: "dim", label: "Dimensions", color: "var(--eng-teal)" });
    }
    return items;
  }, [scene]);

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
      editable={editable}
      selected={selected}
      showExag={showExag}
      exagMode={exagMode}
      exaggerationFactor={exaggerationFactor}
      onExagMode={setExagMode}
      legendItems={legendItems}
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
      {markupOpen && (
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
  editable,
  selected,
  showExag,
  exagMode,
  exaggerationFactor,
  onExagMode,
  legendItems,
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
  editable: boolean;
  selected: boolean;
  showExag: boolean;
  exagMode: ExaggerationMode;
  exaggerationFactor: number;
  onExagMode: (mode: ExaggerationMode) => void;
  legendItems: { key: string; label: string; color: string; dashed?: boolean }[];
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
  const [zoomK, setZoomK] = useState(1);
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

  const handleZoomChange = useCallback((k: number, pxu: number) => {
    setZoomK(k);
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

  const ctrlBtn =
    "inline-flex h-7 items-center justify-center gap-1 rounded-md border border-border-default bg-surface-panel px-2 text-[11px] font-medium text-text-secondary transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:border-accent";

  const hoverBtn =
    "inline-flex h-7 items-center justify-center gap-1 rounded-md px-2 text-[11px] font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-1 focus-visible:ring-accent";

  return (
    <div
      data-illustration-card={scene.id}
      data-illustration-chrome={showChrome ? "visible" : "hidden"}
      className={`eng-illustration-card flex flex-col overflow-hidden rounded-xl border bg-surface-raised ${
        isFull ? "h-full w-full" : className || (compact ? "my-2" : "my-4")
      } ${selected ? "border-accent ring-1 ring-accent/40" : "border-border-default"}`}
    >
      {/* Header (shown in chat, fullscreen, or when toggled visible in a note) */}
      {showChrome && (
        <div
          data-illustration-header
          className="flex flex-wrap items-center justify-between gap-2 border-b border-border-default bg-surface-panel px-3 py-2 print:hidden"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-accent/40 bg-accent/10 text-accent">
              <CompassIcon />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <div role="heading" aria-level={3} className="truncate text-xs font-semibold leading-tight text-text-primary" title={scene.title}>
                  {scene.title}
                </div>
                {scene.units && (
                  <span className="eng-mono shrink-0 rounded border border-border-light bg-surface-raised px-1.5 py-px text-[10px] text-text-muted">
                    {scene.units}
                  </span>
                )}
              </div>
              {scene.subtitle && !compact && (
                <div className="mt-0.5 truncate text-[11px] leading-snug text-text-muted" title={scene.subtitle}>
                  {scene.subtitle}
                </div>
              )}
            </div>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center gap-1">
            {showExag && (
              <div
                role="group"
                aria-label="Exaggeration scale"
                className="flex items-center overflow-hidden rounded-md border border-border-default bg-surface-panel"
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

            {/* Zoom controls */}
            <div
              role="group"
              aria-label="Zoom controls"
              className="flex items-center overflow-hidden rounded-md border border-border-default bg-surface-panel"
            >
              <button
                type="button"
                aria-label="Zoom out"
                title="Zoom out"
                onClick={() => stageHandleRef.current?.zoomOut()}
                className="flex h-7 w-6 items-center justify-center text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary"
              >
                −
              </button>
              <button
                type="button"
                aria-label="Fit illustration"
                title="Reset zoom & fit"
                onClick={() => stageHandleRef.current?.fit()}
                className="eng-mono h-7 min-w-[42px] px-1 text-center text-[11px] text-text-secondary hover:bg-surface-hover hover:text-text-primary"
              >
                {Math.round(zoomK * 100)}%
              </button>
              <button
                type="button"
                aria-label="Zoom in"
                title="Zoom in"
                onClick={() => stageHandleRef.current?.zoomIn()}
                className="flex h-7 w-6 items-center justify-center text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary"
              >
                +
              </button>
            </div>

            {/* Markup & Revise */}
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

            {/* Actions / Insert menu */}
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
              {editable && onRemove && !isFull && (
                <>
                  <div className="my-1 h-px bg-border-default" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActionsMenu(false);
                      onRemove();
                    }}
                    className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-red-400 hover:bg-red-500/10"
                  >
                    Remove illustration
                  </button>
                </>
              )}
            </Popover>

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

            {/* Hide details toggle (when toggled open inside a note) */}
            {chromeToggleable && (
              <button
                type="button"
                aria-label="Hide details"
                title="Hide header, legend & readouts"
                onClick={onToggleChrome}
                className={ctrlBtn}
              >
                <DetailsToggleIcon open={true} />
                <span>Hide details</span>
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

        {/* Sleek top-right hover action bar when inline header & footer chrome are hidden */}
        {!showChrome && (
          <div
            role="toolbar"
            aria-label="Illustration controls"
            data-illustration-hover-controls
            onPointerDown={(e) => e.stopPropagation()}
            className={`absolute right-2.5 top-2.5 z-10 flex items-center gap-0.5 rounded-lg border border-border-strong/90 bg-surface-panel/90 p-0.5 shadow-lg shadow-black/40 backdrop-blur-md transition-opacity duration-150 print:hidden ${
              exportMenu || selected ? "opacity-100" : "opacity-0 group-hover/stage:opacity-100 focus-within:opacity-100"
            }`}
          >
            <button
              type="button"
              aria-label="Show details"
              title="Show header, legend & readouts"
              onClick={onToggleChrome}
              className={hoverBtn}
            >
              <DetailsToggleIcon open={false} />
              <span>Show details</span>
            </button>
            <span aria-hidden className="mx-0.5 h-4 w-px bg-border-default" />
            <button
              type="button"
              aria-label="Markup & Revise"
              title="Draw redlines and pin comments to revise with Co-Pilot"
              onClick={onOpenMarkup}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-semibold text-accent-soft transition-colors hover:bg-accent/20 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <MarkupPenIcon />
              <span>Markup &amp; Revise</span>
            </button>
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
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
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
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-red-500/15 hover:text-red-400 focus:outline-none focus-visible:ring-1 focus-visible:ring-red-400"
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

      {/* Footer: Legend & Readouts (only when chrome is visible) */}
      {showChrome && (legendItems.length > 0 || (scene.readouts && scene.readouts.length > 0)) && (
        <div
          data-illustration-footer
          className="flex flex-wrap items-center justify-between gap-2 border-t border-border-default bg-surface-panel px-3 py-2"
        >
          {/* Legend */}
          {legendItems.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-muted">
              {legendItems.map((item) => (
                <span key={item.key} className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className="inline-block h-0.5 w-3.5 rounded-full"
                    style={{
                      backgroundColor: item.dashed ? "transparent" : item.color,
                      borderTop: item.dashed ? `2px dashed ${item.color}` : undefined,
                    }}
                  />
                  <span>{item.label}</span>
                </span>
              ))}
            </div>
          )}

          {/* Key engineering readouts */}
          {scene.readouts && scene.readouts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {scene.readouts.map((r, idx) => (
                <span
                  key={`${r.label}-${idx}`}
                  className={`eng-mono inline-flex items-baseline gap-1.5 rounded-md border px-2 py-0.5 text-[11px] ${
                    READOUT_TONE_CLASS[r.tone ?? "neutral"]
                  }`}
                >
                  <span className="text-text-muted">{r.label}</span>
                  <span className="font-semibold">{r.value}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CompassIcon() {
  return (
    <svg aria-hidden width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="8" cy="3.5" r="1.4" />
      <path d="M7.2 4.8 L3.2 13.5 M8.8 4.8 L12.8 13.5 M4.5 10.2 C6.5 11.4 9.5 11.4 11.5 10.2" />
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

function DetailsToggleIcon({ open }: { open: boolean }) {
  return (
    <svg aria-hidden width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M2 5.5h12" />
      {open ? <path d="M5.5 9.5h5" /> : <path d="M2 10.5h12" />}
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
