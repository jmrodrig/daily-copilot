import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";

import { Bolt, ChevronDown, ChevronRight, Mic, Pause, Play, Stop, Users } from "../components/icons";
import { Spinner } from "../components/ui";
import { apiUrl } from "../lib/platform";
import { mmss, newWidgetId, useVoice, type LiveSegment } from "../lib/voiceContext";
import SpeakerTagSheet from "./SpeakerTagSheet";

export type ListenParticipant = {
  speaker_id: string;
  display_name: string;
  is_tagged?: boolean;
  email?: string;
  cluster_id?: number | null;
  audio_stem?: string | null;
  snippet_url?: string | null;
  sample_text?: string;
};
export type ListenData = {
  id: string;
  status?: string;
  source?: string;
  recorded_at?: string;
  duration?: number;
  audio_url?: string;
  dialogue?: string;
  full_text?: string;
  participants?: ListenParticipant[];
  [key: string]: unknown;
};

/** What a listen widget needs to know about the note it's in. */
export type ListenNoteContextValue = {
  notePath: string;
  spaceId: number;
  /** Starts a Co-Pilot conversation linked to the note, sending `prompt`. */
  onPromptChat?: (notePath: string, prompt: string) => void;
  /** Saves the note's unsaved edits (Stop runs it before the audio is sent). */
  flush?: () => Promise<void>;
};
export const ListenNoteContext = createContext<ListenNoteContextValue | null>(null);

export function parseListen(raw: string): ListenData {
  try {
    const data = JSON.parse(raw);
    if (data && typeof data === "object") return { ...data, id: typeof data.id === "string" ? data.id : "" } as ListenData;
  } catch {
    // an unreadable payload shows as an empty widget
  }
  return { id: "", status: "idle" };
}

const TURN = /^\[([^\]]+)\]\s*\*\*(.+?):\*\*\s*([\s\S]*)$/;
const PROMPTS = [
  { label: "Summarize", prompt: "Summarize this meeting: the key points, in a few short bullets." },
  { label: "Action items", prompt: "List the action items from this meeting: who does what, and by when if it was said." },
  { label: "Decisions", prompt: "List the decisions made in this meeting, and any open questions." },
] as const;
const BARS = 28;

/** A live waveform: thin bars set straight on the DOM from the recorder's level, never through React state. */
export function Waveform({ active, bars: barCount = BARS }: { active: boolean; bars?: number }) {
  const voice = useVoice();
  const box = useRef<HTMLDivElement>(null);
  const getLevel = useRef(voice.getLevel);
  getLevel.current = voice.getLevel;
  useEffect(() => {
    const bars = Array.from(box.current?.children ?? []) as HTMLElement[];
    const history = new Array<number>(bars.length).fill(0);
    let frame = 0;
    let last = 0;
    const draw = (t: number) => {
      frame = requestAnimationFrame(draw);
      if (t - last < 60) return;
      last = t;
      history.shift();
      history.push(active ? getLevel.current() : 0);
      bars.forEach((bar, i) => {
        bar.style.height = `${Math.round(3 + history[i] * 19)}px`;
      });
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [active]);
  return (
    <div ref={box} aria-hidden="true" className="flex h-6 min-w-0 flex-1 items-center justify-between overflow-hidden" data-testid="waveform">
      {Array.from({ length: barCount }, (_, i) => (
        <span key={i} className="w-[2px] flex-none rounded-full bg-accent/80" style={{ height: 3 }} />
      ))}
    </div>
  );
}

/** The glowing brass dot: pulsing while recording, steady and dimmer while paused. */
function BrassDot({ live }: { live: boolean }) {
  return (
    <span className="relative flex h-2.5 w-2.5 flex-none items-center justify-center" aria-hidden="true">
      {live && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent/60" />}
      <span className={`relative h-2.5 w-2.5 rounded-full bg-accent ${live ? "animate-pulse2 shadow-[0_0_8px_2px_rgba(242,181,68,0.7)]" : "opacity-60 shadow-[0_0_5px_1px_rgba(242,181,68,0.35)]"}`} />
    </span>
  );
}

/** The collapsed Listen bar: bare hairlines with a short status label in the middle. Tap to expand. */
function CollapsedBar({ status, onExpand }: { status: "recording" | "paused" | "processing"; onExpand: () => void }) {
  const label = status === "recording" ? "Meeting in progress, taking notes" : status === "paused" ? "Meeting paused" : "Transcribing meeting…";
  const aria = status === "recording" ? "Meeting in progress, taking notes. Show controls" : status === "paused" ? "Meeting paused. Show controls" : "Transcribing meeting";
  return (
    <button type="button" data-testid="listen-collapsed" aria-expanded="false" aria-label={aria} onClick={onExpand} className="flex h-9 w-full items-center gap-2.5 rounded-lg">
      <span className="h-px flex-1 bg-border-light" aria-hidden="true" />
      {status === "processing" ? <span className="text-accent"><Spinner size={14} /></span> : <BrassDot live={status === "recording"} />}
      <span className="flex-none whitespace-nowrap text-xs text-text-muted">{label}</span>
      <span className="h-px flex-1 bg-border-light" aria-hidden="true" />
    </button>
  );
}

function LiveLines({ segments }: { segments: LiveSegment[] }) {
  return (
    <ol data-testid="live-transcript" aria-live="off" tabIndex={-1} className="listen-transcript !m-0 !list-none space-y-2 !p-0 select-text cursor-text focus:outline-none">
      {segments.map((seg, i) => (
        <li key={`${seg.start}-${i}`}>
          <span className="mr-1.5 font-mono text-xs text-text-muted">{mmss(seg.start)}</span>
          <span className="text-sm leading-5 text-text-primary">{seg.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** The live (unattributed) transcript under the recording controls: pins to the newest line unless scrolled up. */
function LiveTranscriptPane({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const voice = useVoice();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);
  const pinnedRef = useRef(true);
  const count = voice.liveSegments.length;
  const status = voice.status === "paused" ? "Paused" : voice.liveStatus === "offline" ? "Offline · will catch up" : voice.liveStatus === "transcribing" ? "Transcribing…" : "Listening";

  const scrollToEnd = () => {
    const el = scrollRef.current;
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: el.scrollHeight, behavior: reduce ? "auto" : "smooth" });
  };
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
    pinnedRef.current = near;
    setPinned(near);
  };
  useEffect(() => {
    if (open && pinnedRef.current) scrollToEnd();
  }, [count, open]);
  const rePin = () => {
    pinnedRef.current = true;
    setPinned(true);
    scrollToEnd();
  };

  return (
    <div className="border-t border-border/60" data-testid="live-pane">
      <div className="flex h-8 items-center gap-2 px-2.5">
        <span className="font-mono text-xs font-medium tracking-[0.08em] text-accent">LIVE</span>
        <span data-testid="live-status" className="min-w-0 flex-1 truncate text-xs text-text-muted">{status}</span>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Hide live transcript" : "Show live transcript"}
          onClick={onToggle}
          className="flex h-7 w-7 flex-none items-center justify-center rounded-full text-text-muted active:bg-surface-active"
        >
          <ChevronDown size={16} className={open ? "rotate-180" : ""} />
        </button>
      </div>
      {open && (
        <div className="relative">
          <div ref={scrollRef} onScroll={onScroll} data-testid="live-scroll" className="max-h-[30vh] overflow-y-auto overscroll-contain px-2.5 pb-2">
            {voice.liveStatus === "offline" && <p className="pb-1.5 text-xs text-text-muted">Offline · live text paused. Recording continues.</p>}
            {count === 0 ? <p className="py-1 text-xs text-text-muted">Listening… text appears every few seconds</p> : <LiveLines segments={voice.liveSegments} />}
            <p className="pt-1.5 text-xs text-text-muted">Speakers are added when you stop</p>
          </div>
          {!pinned && (
            <button type="button" data-testid="live-jump-latest" onClick={rePin} className="absolute bottom-2 right-2.5 flex h-[26px] items-center rounded-full border border-border-light bg-surface-panel px-2.5 font-mono text-xs text-accent shadow-md">
              ↓ Latest
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Playback bar: play/pause, a brass progress track you can tap or drag to seek, and a mono time readout. */
function AudioPlayer({ src, duration }: { src: string; duration?: number }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [metaDuration, setMetaDuration] = useState(NaN);
  const total = Number.isFinite(metaDuration) && metaDuration > 0 ? metaDuration : typeof duration === "number" && duration > 0 ? duration : 0;
  const pct = total > 0 ? Math.min(100, (current / total) * 100) : 0;

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    let raf = 0;
    const sync = () => {
      setCurrent(a.currentTime || 0);
      if (Number.isFinite(a.duration) && a.duration > 0) setMetaDuration(a.duration);
    };
    const tick = () => {
      sync();
      if (!a.paused && !a.ended) raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      setPlaying(true);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    const onStop = () => {
      setPlaying(false);
      cancelAnimationFrame(raf);
      sync();
    };
    a.addEventListener("play", onPlay);
    a.addEventListener("pause", onStop);
    a.addEventListener("ended", onStop);
    for (const ev of ["timeupdate", "loadedmetadata", "durationchange", "seeked"]) a.addEventListener(ev, sync);
    sync();
    return () => {
      cancelAnimationFrame(raf);
      a.removeEventListener("play", onPlay);
      a.removeEventListener("pause", onStop);
      a.removeEventListener("ended", onStop);
      for (const ev of ["timeupdate", "loadedmetadata", "durationchange", "seeked"]) a.removeEventListener(ev, sync);
    };
  }, [src]);

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) void a.play().catch(() => setPlaying(false));
    else a.pause();
  };
  const seek = (value: number) => {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = value;
    setCurrent(value);
  };

  return (
    <div data-testid="audio-player" className="flex h-9 items-center gap-2 rounded-lg border border-border bg-surface-panel px-2">
      <audio ref={audioRef} preload="metadata" src={src} className="hidden" />
      <button
        type="button"
        aria-label={playing ? "Pause audio" : "Play audio"}
        onClick={toggle}
        className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-accent/15 text-accent active:bg-accent/25"
      >
        {playing ? <Pause size={12} /> : <Play size={12} />}
      </button>
      <div className="relative flex h-6 flex-1 items-center">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-border-light">
          {/* a span: .note-body forces width:100% on any div with an inline width */}
          <span data-testid="audio-progress" className="block h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
        </div>
        <input
          type="range"
          min={0}
          max={total || 0}
          step={0.05}
          value={Math.min(current, total || 0)}
          disabled={!total}
          aria-label="Playback position"
          onChange={(e) => seek(Number(e.target.value))}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
      </div>
      <span data-testid="audio-time" className="flex-none font-mono text-xs tabular-nums text-text-secondary">
        {mmss(current)} / {mmss(total)}
      </span>
    </div>
  );
}

/** The expanded recording row: dot, timer, waveform, Pause/Resume, Stop and Collapse, all on one compact line. */
export function RecordingControls({ onCollapse }: { onCollapse?: () => void }) {
  const voice = useVoice();
  const paused = voice.status === "paused";
  return (
    <div className="flex items-center gap-2 px-2.5 py-2" data-testid="listen-expanded" aria-expanded="true">
      <BrassDot live={!paused} />
      <span role="timer" aria-label="Recording time" className="w-[40px] flex-none font-mono text-xs font-medium text-text-primary" data-testid="record-timer">
        {mmss(voice.elapsed)}
      </span>
      <Waveform active={voice.status === "recording"} bars={16} />
      <button
        type="button"
        aria-label={paused ? "Resume recording" : "Pause recording"}
        onClick={() => (paused ? voice.resume() : voice.pause())}
        className="flex h-8 w-8 flex-none items-center justify-center rounded-full border border-border-light text-text-primary active:bg-surface-active"
      >
        {paused ? <Play size={14} /> : <Pause size={14} />}
      </button>
      <button type="button" aria-label="Stop recording" onClick={() => void voice.stop()} className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-danger text-text-onAccent active:brightness-90">
        <Stop size={14} />
      </button>
      {onCollapse && (
        <button type="button" aria-label="Collapse the Listen bar" onClick={onCollapse} className="flex h-8 w-8 flex-none items-center justify-center rounded-full text-text-muted active:bg-surface-active">
          <ChevronDown size={16} className="rotate-180" />
        </button>
      )}
    </div>
  );
}

/**
 * A note's listen widget on the phone: start recording (draft), watch the waveform, stop, and get the recording, its
 * transcript by speaker, the speaker tags and Co-Pilot shortcuts back. Published notes show the finished result only.
 * Its data is the same ```listen block the desktop writes; the recording itself is held by the app-level voice context,
 * so it carries on while other notes or tabs are open.
 */
export function MobileListenWidget({ data, published, onChange }: { data: ListenData; published: boolean; onChange?: (data: ListenData) => void }) {
  const voice = useVoice();
  const ctx = useContext(ListenNoteContext);
  const [local, setLocal] = useState<ListenData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tagging, setTagging] = useState(false);
  const [open, setOpen] = useState(false);
  // Collapsed to a hairline while recording by default; a failure, or a tap on the glowing logo, opens it.
  const [expanded, setExpanded] = useState(false);
  const [liveOpen, setLiveOpen] = useState(true);
  const [failedLiveOpen, setFailedLiveOpen] = useState(false);
  const lastReveal = useRef(voice.revealNonce);
  const root = useRef<HTMLDivElement>(null);
  const raw = JSON.stringify(data);
  useEffect(() => setLocal(null), [raw]);
  const view = local ?? data;
  const mine = !!view.id && voice.session?.widgetId === view.id;
  const notePath = ctx?.notePath ?? "";
  useEffect(() => {
    if (voice.revealNonce === lastReveal.current) return;
    lastReveal.current = voice.revealNonce;
    if (!mine) return;
    setExpanded(true);
    root.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [voice.revealNonce, mine]);
  const failedHere = mine && voice.status === "failed";
  useEffect(() => {
    if (failedHere) setExpanded(true);
  }, [failedHere]);

  // Stop saves the note before sending the audio.
  const { registerNoteFlush } = voice;
  const flush = ctx?.flush;
  useEffect(() => (view.id && flush ? registerNoteFlush(view.id, flush) : undefined), [view.id, flush, registerNoteFlush]);

  const begin = async () => {
    setError(null);
    if (voice.busy) return setError("Another recording is running. Stop it first.");
    let id = view.id;
    try {
      const rec = await voice.acquireMic();
      if (!id) {
        id = newWidgetId();
        onChange?.({ ...view, id, status: "idle", source: "mic" });
      }
      voice.attachSession({ recorder: rec, widgetId: id, spaceId: ctx?.spaceId ?? 1, notePath, autoTitle: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const completed = view.status === "completed" && !mine;
  const turns = useMemo(() => (view.dialogue ?? "").split(/\n{2,}/).filter((t) => t.trim()), [view.dialogue]);
  const participants = view.participants ?? [];
  const untagged = participants.filter((p) => !p.is_tagged).length;

  let body;
  // Recording / paused / transcribing and failed render bare (no card, no header); the rest sit in the card below.
  let bare: "collapsed" | "expanded" | "failed" | null = null;
  if (mine && (voice.status === "recording" || voice.status === "paused" || voice.status === "processing")) {
    const active = voice.status;
    if (expanded && active !== "processing") {
      bare = "expanded";
      body = (
        <>
          <RecordingControls onCollapse={() => setExpanded(false)} />
          <p className="px-2.5 pb-2 text-xs text-text-muted">
            {voice.interrupted ? "The microphone was interrupted: what was captured is kept. Tap Stop to transcribe it." : voice.wakeLockActive ? "Screen stays on while recording." : "Keep this screen open while recording: this browser can't hold the screen awake."}
          </p>
          <LiveTranscriptPane open={liveOpen} onToggle={() => setLiveOpen((v) => !v)} />
        </>
      );
    } else {
      bare = "collapsed";
      body = (
        <>
          <CollapsedBar status={active} onExpand={() => setExpanded(true)} />
          {active === "processing" && (
            <p role="status" aria-live="polite" className="sr-only">
              Transcribing and working out who spoke…
            </p>
          )}
          {active === "processing" && expanded && liveOpen && voice.liveSegments.length > 0 && (
            <div data-testid="live-preview" className="mt-1 rounded-xl bg-surface-raised/80 opacity-75">
              <div className="flex h-8 items-center gap-2 px-2.5">
                <span className="font-mono text-xs font-medium tracking-[0.08em] text-accent">LIVE</span>
                <span className="text-xs text-text-muted">· Finalizing speakers…</span>
              </div>
              <div className="max-h-[30vh] overflow-y-auto overscroll-contain px-2.5 pb-2">
                <LiveLines segments={voice.liveSegments} />
              </div>
            </div>
          )}
        </>
      );
    }
  } else if (mine && voice.status === "failed") {
    bare = "failed";
    body = (
      <div role="alert" className="rounded-xl border border-danger/50 bg-danger/10 p-3">
        <p className="text-sm text-text-primary">The recording couldn't be transcribed.</p>
        <p className="mt-1 break-words font-mono text-xs text-text-muted">{voice.stopError}</p>
        {voice.liveSegments.length > 0 && (
          <div className="mt-1">
            <button type="button" data-testid="failed-live-toggle" aria-expanded={failedLiveOpen} onClick={() => setFailedLiveOpen((v) => !v)} className="flex h-8 items-center gap-1 text-xs text-text-secondary">
              {failedLiveOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              {failedLiveOpen ? "Hide live preview" : "Show live preview"}
            </button>
            {failedLiveOpen && (
              <div className="max-h-[30vh] overflow-y-auto overscroll-contain pb-1">
                <LiveLines segments={voice.liveSegments} />
              </div>
            )}
          </div>
        )}
        <div className="mt-2 flex gap-2">
          <button type="button" onClick={() => void voice.retry()} className="h-8 rounded-lg bg-accent px-3 text-xs font-semibold text-text-onAccent">
            Try again
          </button>
          <button type="button" onClick={() => voice.cancel()} className="h-8 rounded-lg border border-border-light px-3 text-xs text-text-secondary">
            Discard
          </button>
        </div>
      </div>
    );
  } else if (completed) {
    body = (
      <div className="space-y-3">
        {view.audio_url && <AudioPlayer src={apiUrl(view.audio_url)} duration={view.duration} />}
        {participants.length > 0 && (
          <div className="flex flex-wrap items-center gap-2" aria-label="Participants">
            {participants.map((p) => (
              <span
                key={p.speaker_id}
                className={`inline-flex h-7 items-center rounded-full border px-2.5 text-xs ${p.is_tagged ? "border-accent/50 bg-accent/10 text-accent-soft" : "border-border-light text-text-secondary"}`}
              >
                {p.is_tagged ? p.display_name : `${p.display_name} · untagged`}
              </span>
            ))}
            <button type="button" onClick={() => setTagging(true)} className="flex h-8 items-center gap-1 px-2 text-xs font-medium text-accent">
              <Users size={14} />
              Tag speakers{untagged ? ` (${untagged})` : ""}
            </button>
          </div>
        )}
        {turns.length > 0 && (
          <div>
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-9 w-full items-center gap-2 text-left text-sm font-medium text-text-primary">
              {open ? <ChevronDown size={16} className="text-text-muted" /> : <ChevronRight size={16} className="text-text-muted" />}
              Transcript
              <span className="font-mono text-xs text-text-muted">{turns.length} {turns.length === 1 ? "turn" : "turns"}</span>
            </button>
            {open && (
              <ol tabIndex={-1} className="listen-transcript !m-0 !list-none space-y-3 !p-0 border-t border-border !pt-3 select-text cursor-text focus:outline-none" data-testid="transcript">
                {turns.map((t, i) => {
                  const m = TURN.exec(t.trim());
                  return (
                    <li key={i} className="text-sm leading-5 text-text-primary">
                      {m ? (
                        <>
                          <span className="font-semibold text-accent-soft">{m[2]}</span> <span className="font-mono text-xs text-text-muted">{m[1]}</span>
                          <p className="mt-0.5">{m[3]}</p>
                        </>
                      ) : (
                        t
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}
        {ctx?.onPromptChat && notePath && (
          <div className="no-scrollbar -mx-3 flex gap-1.5 overflow-x-auto px-3" aria-label="Ask Co-Pilot">
            {PROMPTS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => ctx.onPromptChat!(notePath, p.prompt)}
                className="flex h-8 flex-none items-center gap-1 rounded-full border border-border-light bg-surface-panel px-2.5 text-xs font-medium text-text-primary active:bg-surface-active"
              >
                <Bolt size={13} className="text-accent" />
                {p.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  } else if (published) {
    body = <p className="py-1 text-sm text-text-muted">No recording yet · tap Edit to record</p>;
  } else {
    body = (
      <div>
        <button
          type="button"
          onClick={() => void begin()}
          disabled={!notePath}
          className="flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-accent px-3.5 text-sm font-semibold text-text-onAccent active:brightness-90 disabled:opacity-45"
        >
          <Mic size={16} />
          Start listening
        </button>
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    );
  }

  const state = mine ? voice.status : completed ? "completed" : "idle";
  const sheet = tagging && (
    <SpeakerTagSheet
      data={view}
      notePath={notePath}
      spaceId={ctx?.spaceId ?? 1}
      onClose={() => setTagging(false)}
      onSaved={(block) => {
        setLocal(block);
        onChange?.(block);
      }}
    />
  );
  const editable = published ? undefined : false;
  // Tapping a button here must not pull the editor's caret away (the widget is not selectable), or the next tap below it would not place one.
  const keepCaret = (e: React.MouseEvent) => {
    if ((e.target as Element).closest("button")) e.preventDefault();
  };
  if (bare) {
    const cls = bare === "expanded" ? "my-2 rounded-xl bg-surface-raised" : bare === "failed" ? "my-3" : "my-2 bg-transparent";
    return (
      <div ref={root} className={cls} data-testid="listen-widget" data-state={state} contentEditable={editable} onMouseDown={keepCaret}>
        {body}
      </div>
    );
  }
  return (
    <div ref={root} className="my-3 rounded-xl border border-border-light bg-surface-raised p-3" data-testid="listen-widget" data-state={state} contentEditable={editable} onMouseDown={keepCaret}>
      {completed && (
        <div className="mb-2 flex items-center gap-2 text-text-muted">
          <Users size={15} />
          <span className="font-mono text-xs font-medium tracking-[0.08em]">MEETING</span>
          {typeof view.duration === "number" && <span className="font-mono text-xs">{mmss(view.duration)}</span>}
        </div>
      )}
      {body}
      {sheet}
    </div>
  );
}

/** The editor's view of a listen block: its payload is updated in place (flagged so it is neither guarded nor re-saved). */
export function MobileListenNodeView({ node, editor, getPos }: NodeViewProps) {
  const data = useMemo(() => parseListen(String(node.attrs.data ?? "")), [node.attrs.data]);
  const write = (next: ListenData) => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, data: JSON.stringify(next) }).setMeta("listenUpdate", true);
    // A new id has to reach the note on disk (the transcript is written into the block by its id); anything else already has.
    if (next.id === data.id) tr.setMeta("skipAutoSave", true);
    editor.view.dispatch(tr);
  };
  return (
    <NodeViewWrapper data-listen-widget="">
      <MobileListenWidget data={data} published={false} onChange={write} />
    </NodeViewWrapper>
  );
}
