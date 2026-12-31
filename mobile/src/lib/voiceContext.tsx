import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { errorDetail } from "./api";
import { startClientAudioRecording, type ClientRecorder } from "./clientAudio";
import { reportFetch } from "./connection";
import { apiUrl } from "./platform";

/** A completed recording: what a listen block holds, plus where its note ended up (auto-titling may rename it). */
export type VoiceResult = Record<string, unknown> & { id: string; status: "completed"; note_path?: string | null; note_title?: string | null; note_updated?: boolean };

/** A line of the live (unattributed) transcript. */
export type LiveSegment = { start: number; end: number; text: string };
export type LiveStatus = "idle" | "listening" | "transcribing" | "offline";

type LiveChunk = { blob: Blob; offsetSeconds: number; durationSeconds: number };

const MAX_QUEUED_CHUNKS = 3;

export type VoiceStatus = "idle" | "recording" | "paused" | "processing" | "failed";

export type VoiceSession = {
  widgetId: string;
  spaceId: number;
  notePath: string;
  autoTitle: boolean;
};

type Listener = (widgetId: string, result: VoiceResult, session: VoiceSession) => void;

type VoiceContextValue = {
  status: VoiceStatus;
  session: VoiceSession | null;
  /** Whole seconds recorded (paused time excluded). */
  elapsed: number;
  /** A recording is in progress or being sent: no other can start. */
  busy: boolean;
  /** Why the last stop failed (the recording is kept for Retry). */
  stopError: string | null;
  wakeLockActive: boolean;
  /** The microphone was lost mid-recording (taken by a call, unplugged); what was captured is kept. */
  interrupted: boolean;
  /** Bumps when the glowing logo is tapped on the meeting note itself: its Listen bar then expands and scrolls into view. */
  revealNonce: number;
  /** Live, unattributed text of what has been said so far (replaced by the full transcript on Stop). */
  liveSegments: LiveSegment[];
  liveStatus: LiveStatus;
  /** Asks for the microphone: call inside the tap. Throws a readable message when refused. */
  acquireMic: () => Promise<ClientRecorder>;
  /** Tracks a recorder `acquireMic` returned. */
  attachSession: (args: VoiceSession & { recorder: ClientRecorder }) => void;
  /** Starts recording for a widget that is idle in a note. */
  start: (args: VoiceSession) => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => Promise<void>;
  retry: () => Promise<void>;
  /** Throws the recording away. */
  cancel: () => void;
  getLevel: () => number;
  /** Registers what saves the note's unsaved edits; Stop runs it before the audio is sent. */
  registerNoteFlush: (widgetId: string, fn: () => Promise<void>) => () => void;
  /** The user edited the meeting title themselves: never rename it automatically. */
  markTitleEdited: (widgetId: string) => void;
  /** The note holding the recording moved (renamed by the user or by auto-titling). */
  retargetNote: (from: string, to: string) => void;
  requestReveal: () => void;
  /** Called with each finished transcription. Returns its unsubscribe. */
  onResult: (fn: Listener) => () => void;
};

const VoiceContext = createContext<VoiceContextValue | null>(null);

/** The parts of the voice context that never change identity: screens that only react to events (a finished recording, a renamed note) use these so the timer's ticks don't re-render them. */
export type VoiceActions = Pick<VoiceContextValue, "onResult" | "markTitleEdited" | "retargetNote"> & { getSession: () => VoiceSession | null };
const VoiceActionsContext = createContext<VoiceActions | null>(null);

export function MobileVoiceProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [session, setSession] = useState<VoiceSession | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [stopError, setStopError] = useState<string | null>(null);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  const [revealNonce, setRevealNonce] = useState(0);
  const [liveSegments, setLiveSegments] = useState<LiveSegment[]>([]);
  const [liveStatus, setLiveStatus] = useState<LiveStatus>("idle");

  const recorder = useRef<ClientRecorder | null>(null);
  const sessionRef = useRef<VoiceSession | null>(null);
  const statusRef = useRef<VoiceStatus>("idle");
  const blob = useRef<{ data: Blob; extension: string } | null>(null);
  const listeners = useRef(new Set<Listener>());
  const flushers = useRef(new Map<string, () => Promise<void>>());
  const liveRef = useRef<LiveSegment[]>([]);
  const chunkQueue = useRef<LiveChunk[]>([]);
  const chunkAbortRef = useRef<AbortController | null>(null);
  const chunkBusy = useRef(false);
  // Bumped whenever the live session changes or ends, so late responses are ignored.
  const liveGen = useRef(0);
  const wakeLock = useRef<WakeLockSentinel | null>(null);
  // Elapsed time, kept by timestamps so a throttled background tab doesn't lose seconds.
  const clock = useRef({ base: 0, since: 0 });

  const setStatusBoth = (s: VoiceStatus) => {
    statusRef.current = s;
    setStatus(s);
  };
  const setSessionBoth = (s: VoiceSession | null) => {
    sessionRef.current = s;
    setSession(s);
  };
  const seconds = () => Math.floor((clock.current.base + (clock.current.since ? Date.now() - clock.current.since : 0)) / 1000);

  // ---- Wake lock -------------------------------------------------------------------------------------------------------
  const acquireWakeLock = useCallback(async () => {
    try {
      if (!("wakeLock" in navigator) || wakeLock.current) return;
      const sentinel = await navigator.wakeLock.request("screen");
      wakeLock.current = sentinel;
      setWakeLockActive(true);
      sentinel.addEventListener("release", () => {
        if (wakeLock.current === sentinel) wakeLock.current = null;
        setWakeLockActive(false);
      });
    } catch {
      setWakeLockActive(false);
    }
  }, []);
  const releaseWakeLock = useCallback(() => {
    const sentinel = wakeLock.current;
    wakeLock.current = null;
    setWakeLockActive(false);
    void sentinel?.release().catch(() => {});
  }, []);

  useEffect(() => {
    // The browser drops the lock when the page is hidden: take it again on return while still recording.
    const onVisible = () => {
      if (document.visibilityState === "visible" && (statusRef.current === "recording" || statusRef.current === "paused")) void acquireWakeLock();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [acquireWakeLock]);

  // ---- Timer -----------------------------------------------------------------------------------------------------------
  useEffect(() => {
    if (status !== "recording" && status !== "paused") return;
    const t = setInterval(() => setElapsed(seconds()), 500);
    return () => clearInterval(t);
  }, [status]);

  // Leaving the page loses a recording that isn't uploaded yet.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (statusRef.current === "idle") return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  // ---- Recording -------------------------------------------------------------------------------------------------------
  const resetLiveQueue = useCallback(() => {
    liveGen.current += 1;
    chunkQueue.current = [];
    chunkAbortRef.current?.abort();
    chunkAbortRef.current = null;
    chunkBusy.current = false;
  }, []);

  const pumpChunks = useCallback(async () => {
    if (chunkBusy.current) return;
    const gen = liveGen.current;
    const chunk = chunkQueue.current.shift();
    if (!chunk) return;
    chunkBusy.current = true;
    const controller = new AbortController();
    chunkAbortRef.current = controller;
    setLiveStatus("transcribing");
    try {
      const form = new FormData();
      form.append("file", chunk.blob, "chunk.wav");
      form.append("offset_seconds", String(chunk.offsetSeconds));
      form.append("previous_text", liveRef.current.map((x) => x.text).join(" ").slice(-300));
      const res = await fetch(apiUrl("/api/voice/transcribe-chunk"), { method: "POST", body: form, signal: controller.signal });
      if (gen !== liveGen.current) return;
      if (!res.ok) throw new Error(`chunk ${res.status}`);
      const data = (await res.json()) as { segments?: LiveSegment[] };
      if (gen !== liveGen.current) return;
      const fresh = (data.segments ?? []).filter((x) => x.text && x.text.trim());
      if (fresh.length) {
        liveRef.current = [...liveRef.current, ...fresh];
        setLiveSegments(liveRef.current);
      }
      setLiveStatus("listening");
    } catch (err) {
      if (gen !== liveGen.current || (err instanceof DOMException && err.name === "AbortError")) return;
      // Quiet: the full recording still uploads on Stop, so this never fails the meeting or flags the connection.
      setLiveStatus("offline");
    } finally {
      if (gen === liveGen.current) {
        chunkBusy.current = false;
        if (chunkAbortRef.current === controller) chunkAbortRef.current = null;
        if (chunkQueue.current.length) void pumpChunks();
      }
    }
  }, []);

  const enqueueChunk = useCallback(
    (chunk: LiveChunk) => {
      if (statusRef.current !== "recording" && statusRef.current !== "paused") return;
      chunkQueue.current.push(chunk);
      while (chunkQueue.current.length > MAX_QUEUED_CHUNKS) chunkQueue.current.shift();
      void pumpChunks();
    },
    [pumpChunks],
  );

  const acquireMic = useCallback(async () => {
    if (statusRef.current !== "idle") throw new Error("A recording is already running. Stop it first.");
    return startClientAudioRecording("mic", {
      onChunk: enqueueChunk,
      onEnded: () => {
        // The microphone went away: keep what was recorded so far (Stop still sends it).
        setInterrupted(true);
        if (statusRef.current === "recording") {
          clock.current = { base: clock.current.base + (Date.now() - clock.current.since), since: 0 };
          setStatusBoth("paused");
        }
      },
    });
  }, [enqueueChunk]);

  const attachSession = useCallback(
    ({ recorder: rec, ...s }: VoiceSession & { recorder: ClientRecorder }) => {
      recorder.current = rec;
      blob.current = null;
      resetLiveQueue();
      liveRef.current = [];
      setLiveSegments([]);
      setLiveStatus("listening");
      clock.current = { base: 0, since: Date.now() };
      setElapsed(0);
      setStopError(null);
      setInterrupted(false);
      setSessionBoth(s);
      setStatusBoth("recording");
      void acquireWakeLock();
    },
    [acquireWakeLock, resetLiveQueue],
  );

  const start = useCallback(
    async (s: VoiceSession) => {
      const rec = await acquireMic();
      attachSession({ ...s, recorder: rec });
    },
    [acquireMic, attachSession],
  );

  const pause = useCallback(() => {
    if (statusRef.current !== "recording") return;
    recorder.current?.pause();
    clock.current = { base: clock.current.base + (Date.now() - clock.current.since), since: 0 };
    setElapsed(seconds());
    setStatusBoth("paused");
  }, []);
  const resume = useCallback(() => {
    if (statusRef.current !== "paused") return;
    recorder.current?.resume();
    clock.current = { base: clock.current.base, since: Date.now() };
    setStatusBoth("recording");
  }, []);

  const finish = useCallback(() => {
    recorder.current = null;
    blob.current = null;
    setSessionBoth(null);
    setStatusBoth("idle");
    setInterrupted(false);
    resetLiveQueue();
    liveRef.current = [];
    setLiveSegments([]);
    setLiveStatus("idle");
    releaseWakeLock();
  }, [releaseWakeLock, resetLiveQueue]);

  const cancel = useCallback(() => {
    recorder.current?.cleanup();
    finish();
  }, [finish]);

  const upload = useCallback(
    async (s: VoiceSession, data: Blob, extension: string) => {
      const form = new FormData();
      form.append("file", data, `recording${extension}`);
      form.append("space_id", String(s.spaceId));
      form.append("note_path", s.notePath);
      form.append("widget_id", s.widgetId);
      form.append("source", "mic");
      form.append("auto_title", s.autoTitle ? "true" : "false");
      let res: Response;
      try {
        res = await fetch(apiUrl("/api/voice/transcribe"), { method: "POST", body: form });
      } catch (err) {
        reportFetch(false);
        throw err;
      }
      if (res.status < 500) reportFetch(true);
      if (!res.ok) throw new Error(await errorDetail(res));
      return (await res.json()) as VoiceResult;
    },
    [],
  );

  const send = useCallback(async () => {
    const s = sessionRef.current;
    const held = blob.current;
    if (!s || !held) return;
    setStatusBoth("processing");
    setStopError(null);
    try {
      const result = await upload(s, held.data, held.extension);
      const final = sessionRef.current ?? s;
      finish();
      listeners.current.forEach((fn) => fn(s.widgetId, result, final));
    } catch (err) {
      setStopError(err instanceof Error ? err.message : String(err));
      setStatusBoth("failed");
    }
  }, [finish, upload]);

  const stop = useCallback(async () => {
    const s = sessionRef.current;
    const rec = recorder.current;
    if (!s || !rec || (statusRef.current !== "recording" && statusRef.current !== "paused")) return;
    setElapsed(seconds());
    // Live chunks stop here; the text so far stays visible until the full transcript replaces it.
    resetLiveQueue();
    setLiveStatus("idle");
    setStatusBoth("processing");
    // What was typed during the meeting is saved before the transcript is written into the note.
    try {
      await flushers.current.get(s.widgetId)?.();
    } catch {
      // The note's own save state shows the failure; the recording still goes.
    }
    try {
      blob.current = { data: await rec.stop(), extension: rec.extension };
    } catch (err) {
      setStopError(err instanceof Error ? err.message : String(err));
      setStatusBoth("failed");
      return;
    }
    recorder.current = null;
    releaseWakeLock();
    await send();
  }, [releaseWakeLock, resetLiveQueue, send]);

  const retry = useCallback(async () => {
    await send();
  }, [send]);

  // Stable functions: effects that depend on them must not re-run every time the timer ticks.
  const getLevel = useCallback(() => recorder.current?.getLevel() ?? 0, []);
  const registerNoteFlush = useCallback((widgetId: string, fn: () => Promise<void>) => {
    flushers.current.set(widgetId, fn);
    return () => {
      if (flushers.current.get(widgetId) === fn) flushers.current.delete(widgetId);
    };
  }, []);
  const markTitleEdited = useCallback((widgetId: string) => {
    const s = sessionRef.current;
    if (s && s.widgetId === widgetId && s.autoTitle) setSessionBoth({ ...s, autoTitle: false });
  }, []);
  const retargetNote = useCallback((from: string, to: string) => {
    const s = sessionRef.current;
    if (s && s.notePath === from) setSessionBoth({ ...s, notePath: to });
  }, []);
  const requestReveal = useCallback(() => setRevealNonce((n) => n + 1), []);
  const onResult = useCallback((fn: Listener) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);

  const value = useMemo<VoiceContextValue>(
    () => ({
      status,
      session,
      elapsed,
      busy: status !== "idle",
      stopError,
      wakeLockActive,
      interrupted,
      revealNonce,
      liveSegments,
      liveStatus,
      acquireMic,
      attachSession,
      start,
      pause,
      resume,
      stop,
      retry,
      cancel,
      getLevel,
      registerNoteFlush,
      markTitleEdited,
      retargetNote,
      requestReveal,
      onResult,
    }),
    [status, session, elapsed, stopError, wakeLockActive, interrupted, revealNonce, liveSegments, liveStatus, acquireMic, attachSession, start, pause, resume, stop, retry, cancel, getLevel, registerNoteFlush, markTitleEdited, retargetNote, requestReveal, onResult],
  );
  const getSession = useCallback(() => sessionRef.current, []);
  const actions = useMemo<VoiceActions>(() => ({ onResult, markTitleEdited, retargetNote, getSession }), [onResult, markTitleEdited, retargetNote, getSession]);
  return (
    <VoiceActionsContext.Provider value={actions}>
      <VoiceContext.Provider value={value}>{children}</VoiceContext.Provider>
    </VoiceActionsContext.Provider>
  );
}

export function useVoice(): VoiceContextValue {
  const ctx = useContext(VoiceContext);
  if (!ctx) throw new Error("useVoice outside MobileVoiceProvider");
  return ctx;
}

export function useVoiceActions(): VoiceActions {
  const ctx = useContext(VoiceActionsContext);
  if (!ctx) throw new Error("useVoiceActions outside MobileVoiceProvider");
  return ctx;
}

/** `lw_` and twelve hex digits: a listen widget's id. */
export const newWidgetId = () => `lw_${Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("")}`;

export const mmss = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
