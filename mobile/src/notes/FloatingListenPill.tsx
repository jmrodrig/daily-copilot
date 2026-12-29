import { useEffect, useRef, useState } from "react";

import { Pause, Play, Stop } from "../components/icons";
import { Spinner } from "../components/ui";
import { mmss, useVoice } from "../lib/voiceContext";
import { Waveform } from "./MobileListenWidget";

/**
 * The recording's floating pill: it follows the user around the app (other notes, the Tasks and Co-Pilot tabs) so a
 * meeting in progress is never out of sight, and tapping it returns to the meeting note. It sits above the editor's
 * toolbar or the bottom bar, left of the create button on the Notes list, and hides while the meeting note's own
 * widget is on screen.
 */
export default function FloatingListenPill({ onOpenNote, leaveRoomForFab }: { onOpenNote: (path: string) => void; leaveRoomForFab: boolean }) {
  const voice = useVoice();
  const box = useRef<HTMLDivElement>(null);
  const [bottom, setBottom] = useState(12);
  const active = voice.status !== "idle" && !voice.inlineVisible;

  // Docks above the editor toolbar when one is showing, else above the bottom edge of the screen area.
  useEffect(() => {
    if (!active) return;
    const measure = () => {
      const parent = box.current?.offsetParent as HTMLElement | null;
      const toolbar = document.querySelector<HTMLElement>('[data-testid="editor-toolbar"]');
      if (!parent) return;
      const room = toolbar && toolbar.offsetParent !== null ? Math.max(0, parent.getBoundingClientRect().bottom - toolbar.getBoundingClientRect().top) : 0;
      setBottom(room + 12);
    };
    measure();
    const t = setInterval(measure, 300);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      clearInterval(t);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [active]);

  if (!active || !voice.session) return null;
  const { status, session } = voice;
  const paused = status === "paused";
  const live = status === "recording" || paused;
  const label = status === "recording" ? "Recording" : paused ? "Recording paused" : status === "processing" ? "Transcribing the recording" : "The recording couldn't be transcribed";

  return (
    <div
      ref={box}
      data-testid="listen-pill"
      className={`absolute left-3 z-40 flex h-12 items-center gap-1 rounded-full border border-border-strong bg-surface-raised pl-1 pr-1 shadow-2xl ${leaveRoomForFab ? "right-[88px]" : "right-3"}`}
      style={{ bottom }}
    >
      <span className="sr-only" role="status" aria-live="polite">
        {label}
      </span>
      <button type="button" aria-label="Back to the meeting note" onClick={() => onOpenNote(session.notePath)} className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-full pl-3 pr-1 text-left">
        {status === "processing" ? (
          <Spinner size={14} />
        ) : (
          <span className={`h-3 w-3 flex-none rounded-full bg-danger ${status === "recording" ? "animate-pulse2" : ""}`} aria-hidden="true" />
        )}
        {live ? (
          <>
            <span role="timer" aria-label="Recording time" className="flex-none font-mono text-[15px] font-medium text-text-primary">
              {mmss(voice.elapsed)}
            </span>
            <Waveform active={status === "recording"} bars={12} />
          </>
        ) : (
          <span className="truncate text-sm text-text-primary">{status === "processing" ? "Transcribing…" : "Upload failed"}</span>
        )}
      </button>
      {live && (
        <>
          <button
            type="button"
            aria-label={paused ? "Resume recording" : "Pause recording"}
            onClick={() => (paused ? voice.resume() : voice.pause())}
            className="flex h-11 w-11 flex-none items-center justify-center rounded-full text-text-primary active:bg-surface-active"
          >
            {paused ? <Play size={18} /> : <Pause size={18} />}
          </button>
          <button type="button" aria-label="Stop recording" onClick={() => void voice.stop()} className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-danger text-text-onAccent active:brightness-90">
            <Stop size={18} />
          </button>
        </>
      )}
      {status === "failed" && (
        <button type="button" onClick={() => void voice.retry()} className="h-11 flex-none rounded-full px-4 text-sm font-semibold text-accent">
          Retry
        </button>
      )}
    </div>
  );
}
