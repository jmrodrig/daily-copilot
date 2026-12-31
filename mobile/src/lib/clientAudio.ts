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
  /** Pause-aligned 16 kHz mono WAV chunks of the active (non-paused) audio, for the live transcript. */
  onChunk?: (chunk: { blob: Blob; offsetSeconds: number; durationSeconds: number }) => void;
};

const TARGET_RATE = 16000;
const MIN_CHUNK_SEC = 4.0;
const MAX_CHUNK_SEC = 7.0;
const PAUSE_MS = 350;
const SILENCE_RMS = 0.008;
const PAUSE_RMS = 0.014;
const FLUSH_MIN_SEC = 0.6;
const FRAME = TARGET_RATE / 10; // 100 ms

/** Linear-interpolation downsample to 16 kHz (inputs at or below 16 kHz are returned as-is). */
export function downsampleTo16k(samples: Float32Array, inputRate: number): Float32Array {
  if (inputRate <= TARGET_RATE) return samples;
  const ratio = inputRate / TARGET_RATE;
  const length = Math.floor(samples.length / ratio);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, samples.length - 1);
    const frac = pos - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return out;
}

/** 16-bit mono 16 kHz RIFF PCM WAV. */
export function encodeWav16k(samples: Float32Array): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const str = (o: number, t: string) => {
    for (let i = 0; i < t.length; i++) view.setUint8(o + i, t.charCodeAt(i));
  };
  str(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, TARGET_RATE, true);
  view.setUint32(28, TARGET_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  str(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

const rms = (a: Float32Array, from: number, to: number) => {
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) sum += a[i] * a[i];
  return Math.sqrt(sum / (to - from));
};

/** Collects 16 kHz samples and cuts them at pauses. */
function createChunker(emit: NonNullable<ClientRecordingOptions["onChunk"]>) {
  let buf: Float32Array[] = [];
  let len = 0;
  let cursor = 0; // active 16 kHz samples already emitted or skipped

  const flatten = () => {
    const all = new Float32Array(len);
    let o = 0;
    for (const b of buf) {
      all.set(b, o);
      o += b.length;
    }
    return all;
  };
  const maxFrameRms = (a: Float32Array) => {
    let m = 0;
    for (let i = 0; i + FRAME <= a.length; i += FRAME) m = Math.max(m, rms(a, i, i + FRAME));
    return m === 0 && a.length ? rms(a, 0, a.length) : m;
  };
  const cut = (a: Float32Array, at: number) => {
    const head = a.subarray(0, at);
    if (head.length && maxFrameRms(head) >= SILENCE_RMS) {
      emit({ blob: encodeWav16k(head), offsetSeconds: cursor / TARGET_RATE, durationSeconds: head.length / TARGET_RATE });
    }
    cursor += head.length;
    const rest = a.slice(at);
    buf = rest.length ? [rest] : [];
    len = rest.length;
  };
  const trailingPauseMs = (a: Float32Array) => {
    let frames = 0;
    for (let end = a.length; end - FRAME >= 0; end -= FRAME) {
      if (rms(a, end - FRAME, end) < PAUSE_RMS) frames++;
      else break;
    }
    return frames * 100;
  };

  return {
    push(samples: Float32Array) {
      buf.push(samples);
      len += samples.length;
      const sec = len / TARGET_RATE;
      if (sec < MIN_CHUNK_SEC) return;
      const a = flatten();
      buf = [a];
      if (sec >= MAX_CHUNK_SEC) {
        // Split at the quietest 100 ms frame of the last second so a word isn't clipped.
        const lastFrames = Math.floor(TARGET_RATE / FRAME);
        let best = a.length;
        let bestRms = Infinity;
        for (let k = 0; k < lastFrames; k++) {
          const end = a.length - k * FRAME;
          const start = end - FRAME;
          if (start < 0) break;
          const r = rms(a, start, end);
          if (r < bestRms) {
            bestRms = r;
            best = start + FRAME / 2;
          }
        }
        cut(a, Math.floor(best));
      } else if (trailingPauseMs(a) >= PAUSE_MS) {
        cut(a, a.length);
      }
    },
    flush(minSec: number) {
      if (!len) return;
      const a = flatten();
      if (a.length / TARGET_RATE >= minSec) cut(a, a.length);
      else {
        cursor += a.length;
        buf = [];
        len = 0;
      }
    },
    reset() {
      buf = [];
      len = 0;
    },
  };
}

const WORKLET_SOURCE = `class PcmTap extends AudioWorkletProcessor {
  process(inputs) { const c = inputs[0] && inputs[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; }
}
registerProcessor("pcm-tap", PcmTap);`;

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

  let chunker: ReturnType<typeof createChunker> | null = null;
  let tapDisconnect: (() => void) | null = null;
  const stopTap = () => {
    tapDisconnect?.();
    tapDisconnect = null;
    chunker?.reset();
    chunker = null;
  };

  const cleanup = () => {
    stopTap();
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
  if (options.onChunk && context) {
    const ctx = context;
    const c = createChunker(options.onChunk);
    chunker = c;
    const onSamples = (data: Float32Array) => {
      if (!chunker || recorder.state !== "recording") return;
      c.push(downsampleTo16k(data, ctx.sampleRate));
    };
    try {
      const source = ctx.createMediaStreamSource(input);
      const sink = ctx.createGain();
      sink.gain.value = 0;
      sink.connect(ctx.destination);
      let started = false;
      if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
        try {
          const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "application/javascript" }));
          await ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          const node = new AudioWorkletNode(ctx, "pcm-tap");
          node.port.onmessage = (e) => onSamples(e.data as Float32Array);
          source.connect(node);
          node.connect(sink);
          tapDisconnect = () => {
            node.port.onmessage = null;
            try {
              source.disconnect(node);
              node.disconnect();
              sink.disconnect();
            } catch {
              /* already gone */
            }
          };
          started = true;
        } catch {
          started = false;
        }
      }
      if (!started) {
        const node = ctx.createScriptProcessor(4096, 1, 1);
        node.onaudioprocess = (e) => onSamples(new Float32Array(e.inputBuffer.getChannelData(0)));
        source.connect(node);
        node.connect(sink);
        tapDisconnect = () => {
          node.onaudioprocess = null;
          try {
            source.disconnect(node);
            node.disconnect();
            sink.disconnect();
          } catch {
            /* already gone */
          }
        };
      }
    } catch {
      stopTap();
    }
  }
  // In slices, so a long meeting isn't held as one buffer till the end.
  recorder.start(1000);

  return {
    mimeType: type,
    extension: extensionFor(type),
    pause: () => {
      if (recorder.state !== "recording") return;
      chunker?.flush(FLUSH_MIN_SEC);
      recorder.pause();
    },
    resume: () => recorder.state === "paused" && recorder.resume(),
    stop: async () => {
      stopping = true;
      stopTap();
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
