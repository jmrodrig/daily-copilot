/**
 * Recording a listen widget from the phone's microphone: MediaRecorder makes WebM/Opus (or the best this browser can),
 * which the backend transcribes once it's stopped (POST /api/voice/transcribe). Mic only: the phone has no system audio.
 * An AnalyserNode reads the live level (`getLevel`, 0..1) for the waveform: it is read from a requestAnimationFrame loop,
 * never held in React state.
 */

export type ClientRecorder = {
  mimeType: string;
  extension: string;
  pause: () => void;
  resume: () => void;
  /** Stop recording and let go of the microphone: the recording. */
  stop: () => Promise<Blob>;
  /** The live input level, 0..1. */
  getLevel: () => number;
  /** Let go of the microphone, keeping nothing. */
  cleanup: () => void;
};

export type ClientRecordingOptions = {
  /** The microphone stopped by itself (unplugged, taken by a call). */
  onEnded?: () => void;
  onMuteChange?: (muted: boolean) => void;
};

const MIME_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/ogg", "audio/mp4"];

/** Why this page can't record at all, or null if it can. */
export function clientAudioUnavailable(): string | null {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return typeof window !== "undefined" && !window.isSecureContext
      ? "The browser only lets a secure page record: open the app over https to listen here."
      : "This browser can't record audio.";
  }
  if (typeof MediaRecorder === "undefined") return "This browser can't record audio (no MediaRecorder).";
  return null;
}

const bestMimeType = () => MIME_TYPES.find((type) => MediaRecorder.isTypeSupported?.(type)) ?? "";
const extensionFor = (mime: string) => (mime.includes("ogg") ? ".ogg" : mime.includes("mp4") ? ".m4a" : ".webm");

/** Start recording the microphone. Call it inside the tap that asks for it, so the permission prompt is allowed. */
export async function startClientAudioRecording(_source: "mic", options: ClientRecordingOptions = {}): Promise<ClientRecorder> {
  const unavailable = clientAudioUnavailable();
  if (unavailable) throw new Error(unavailable);

  let input: MediaStream;
  try {
    input = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (err) {
    if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError")) {
      throw new Error("The microphone isn't allowed. Allow it for this site in the browser, then try again.");
    }
    if (err instanceof DOMException && (err.name === "NotFoundError" || err.name === "OverconstrainedError")) {
      throw new Error("No microphone was found on this phone.");
    }
    throw err;
  }

  let context: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  const samples = new Uint8Array(256);
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      context = new Ctx();
      analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(input).connect(analyser);
    }
  } catch {
    context = null;
    analyser = null;
  }

  const cleanup = () => {
    input.getTracks().forEach((t) => t.stop());
    if (context && context.state !== "closed") void context.close().catch(() => {});
  };

  const mimeType = bestMimeType();
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(input, mimeType ? { mimeType } : undefined);
  } catch (err) {
    cleanup();
    throw err;
  }
  const type = recorder.mimeType || mimeType || "audio/webm";
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  const stopped = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type }));
  });
  let stopping = false;
  for (const track of input.getAudioTracks()) {
    track.addEventListener("ended", () => !stopping && options.onEnded?.());
    track.addEventListener("mute", () => options.onMuteChange?.(true));
    track.addEventListener("unmute", () => options.onMuteChange?.(false));
  }
  // In slices, so a long meeting isn't held as one buffer till the end.
  recorder.start(1000);

  return {
    mimeType: type,
    extension: extensionFor(type),
    pause: () => recorder.state === "recording" && recorder.pause(),
    resume: () => recorder.state === "paused" && recorder.resume(),
    stop: async () => {
      stopping = true;
      if (recorder.state !== "inactive") recorder.stop();
      try {
        return await stopped;
      } finally {
        cleanup();
      }
    },
    getLevel: () => {
      if (!analyser || recorder.state !== "recording") return 0;
      analyser.getByteTimeDomainData(samples);
      let peak = 0;
      for (const v of samples) peak = Math.max(peak, Math.abs(v - 128));
      return Math.min(1, peak / 64);
    },
    cleanup: () => {
      stopping = true;
      recorder.ondataavailable = null;
      if (recorder.state !== "inactive") recorder.stop();
      cleanup();
    },
  };
}
