"""Voice notes: capture the microphone and/or the system audio (a Teams call, through WASAPI loopback), transcribe it
offline with faster-whisper, and attribute the dialogue to speakers (WeSpeaker CAM++ embeddings, clustered, then
matched against enrolled voiceprints). Ported from First Mate (`app/recorder.py`, `transcriber.py`, `contacts.py`).

Everything is kept under `<data_dir>/voice/`:

    recordings/          the recorded (or uploaded) audio, with a `.txt` transcript beside each
    snippets/            a short clip of each speaker who wasn't recognised, to listen to before naming them
    embeddings/          each recording's per-speaker embedding, read when a speaker is tagged
    voiceprints/<id>.npy an enrolled contact's voiceprint
    contacts.json        the enrolled contacts (name, email)

A recording is embedded in its note as a ```listen fenced block of JSON on one line (see `listen_block_markdown`), the
way a whiteboard is. Only one recording runs at a time, across the app (`SESSION`).

When pyaudiowpatch finds no audio device (its MME, DirectSound and WASAPI can come up empty), they're found and
recorded with sounddevice instead, whose PortAudio has Windows WDM-KS: the system audio is then a "Stereo Mix" input.

The heavy libraries (pyaudiowpatch, sounddevice, faster-whisper, onnxruntime, scipy, av) are imported when first used, so the
backend starts, and its tests run, without them.
"""

from __future__ import annotations

import datetime
import io
import json
import logging
import os
import queue
import re
import threading
import time
import wave
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from config import BACKEND_DIR, get_settings

logger = logging.getLogger(__name__)

# Suppress Hugging Face's symlink warning on Windows without developer mode.
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

SPEAKER_MODEL_PATH = BACKEND_DIR / "models" / "wespeaker_en_voxceleb_CAM++.onnx"
# Fetched from here when it isn't in backend/models/.
SPEAKER_MODEL_REPO = ("csukuangfj/speaker-embedding-models", "wespeaker_en_voxceleb_CAM++.onnx")

# What a recording captures: the microphone, the system audio (what the speakers play: the other side of a call), or both.
SOURCES = ("mic", "loopback", "mixed")
TARGET_RATE = 16000  # what Whisper and CAM++ expect

# Cosine similarity a speaker's embedding must reach to be taken for an enrolled voiceprint.
MATCH_THRESHOLD = 0.72
# Clustering (cosine distance): below SINGLE_SPEAKER_DISTANCE at the top merge it's one speaker; else clusters are cut here.
SINGLE_SPEAKER_DISTANCE = 0.68
CLUSTER_DISTANCE = 0.78
# A speaker's snippet: their first turn of this many seconds, else their longest.
SNIPPET_SECONDS = (2.0, 6.0)
# A pause this long (s) starts a new turn even when the speaker hasn't changed.
TURN_PAUSE_SECONDS = 4.0

# Recording and snippet file names: no folders, no dot files.
_FILE_NAME_RE = re.compile(r"\A[\w-][\w.-]*\Z")


class VoiceError(Exception):
    """A recording can't be started or handled (no audio device, say); the message says why."""


class SessionBusyError(VoiceError):
    """A recording is already running (or still being transcribed): there's only ever one."""


class NoSessionError(VoiceError):
    """There's no recording to pause, resume or stop."""


# --- Storage ---------------------------------------------------------------------------------------------------


def voice_dir() -> Path:
    return get_settings().data_dir / "voice"


def _dir(name: str) -> Path:
    path = voice_dir() / name
    path.mkdir(parents=True, exist_ok=True)
    return path


def recordings_dir() -> Path:
    return _dir("recordings")


def snippets_dir() -> Path:
    return _dir("snippets")


def embeddings_dir() -> Path:
    return _dir("embeddings")


def voiceprints_dir() -> Path:
    return _dir("voiceprints")


def contacts_file() -> Path:
    return voice_dir() / "contacts.json"


def stored_file(folder: Path, name: str) -> Path:
    """`name` in `folder` (a recording or a snippet), refusing anything that isn't a plain file name there."""
    if not _FILE_NAME_RE.match(name):
        raise ValueError(f"Not a file name: {name!r}")
    path = folder / name
    if not path.is_file():
        raise FileNotFoundError(name)
    return path


def audio_url(name: str) -> str:
    return f"/api/voice/audio/{name}"


def snippet_url(name: str) -> str:
    return f"/api/voice/snippets/{name}"


def new_recording_path(suffix: str = ".wav") -> Path:
    """`recordings/voice_<timestamp><suffix>`, never an existing file."""
    folder = recordings_dir()
    stem = f"voice_{datetime.datetime.now():%Y%m%d_%H%M%S}"
    path, n = folder / f"{stem}{suffix}", 1
    while path.exists():
        n += 1
        path = folder / f"{stem}_{n}{suffix}"
    return path


# Browsers' MediaRecorder writes WebM without a Duration or Cues, so <audio> can't show its length or seek in it.
_REMUX_LOCK = threading.Lock()


def ensure_seekable_audio(path: Path) -> bool:
    """Give the WebM recording at `path` a Duration and Cues (a lossless stream-copy remux, then an atomic replace)
    when it has none; True if it was rewritten. False for anything else (not WebM, already seekable, unreadable):
    never raises."""
    if path.suffix.lower() != ".webm" or not path.is_file():
        return False
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.remux.webm")
    with _REMUX_LOCK:
        try:
            import av  # noqa: PLC0415 - only needed for browser recordings

            with av.open(str(path)) as source:
                if source.duration is not None and source.duration > 0:
                    return False
                in_stream = next(s for s in source.streams if s.type == "audio")
                with av.open(str(tmp), mode="w", format="webm") as out:
                    out_stream = out.add_stream_from_template(in_stream)
                    for packet in source.demux(in_stream):
                        if packet.dts is None:
                            continue
                        packet.stream = out_stream
                        out.mux(packet)
            if tmp.stat().st_size <= 0:
                raise VoiceError("the remuxed file is empty")
            os.replace(tmp, path)
            return True
        except Exception as exc:  # noqa: BLE001 - a corrupt upload or a locked file must not break upload or playback
            logger.warning("Could not make %s seekable: %s", path.name, exc)
            return False
        finally:
            tmp.unlink(missing_ok=True)


# --- Audio devices and capture ---------------------------------------------------------------------------------


def _pyaudio():
    try:
        import pyaudiowpatch
    except ImportError as exc:  # not installed, or not on Windows
        raise VoiceError("Audio capture needs pyaudiowpatch (Windows only): pip install pyaudiowpatch") from exc
    return pyaudiowpatch


def _sounddevice():
    try:
        import sounddevice
    except (ImportError, OSError) as exc:  # not installed, or no PortAudio library
        raise VoiceError("Audio capture needs sounddevice: pip install sounddevice") from exc
    return sounddevice


# Input devices that record what the speakers play (sounddevice has no WASAPI loopback flag: these are told by name).
_LOOPBACK_NAME_RE = re.compile(r"stereo ?mix|wave out mix|what u hear|loopback", re.IGNORECASE)


# A device named by an unresolved Windows resource string (a Bluetooth headset's, say):
# `Headset (@System32\drivers\bthhfenum.sys,#2;%1 Hands-Free%0 ;(MOMENTUM 4))`, the name being the last argument.
_RESOURCE_NAME_RE = re.compile(r"\(@[^()]*;\((?P<name>[^()]*)\)\)$")


def _clean_device_name(name: str) -> str:
    """`name` on one line, a resource string's name in place of it (`Headset (MOMENTUM 4)`)."""
    return _RESOURCE_NAME_RE.sub(r"(\g<name>)", " ".join(name.split()))


# Microphones ranked for the default: a dedicated one (a USB or webcam mic, a headset) first, then one named a
# microphone, then any other, and last a sound card's chassis jacks (a front-panel mic, line in, aux), which record
# digital silence when nothing is plugged in, yet are often the system's default input.
_DEDICATED_MIC_RE = re.compile(r"canyon|usb|webcam|web cam|camera", re.IGNORECASE)
_NAMED_MIC_RE = re.compile(r"^microphone|headset", re.IGNORECASE)
_CHASSIS_MIC_RE = re.compile(r"front ?mic|rear ?mic|line ?in|aux|mic in at", re.IGNORECASE)


def _mic_rank(name: str) -> int:
    if _DEDICATED_MIC_RE.search(name):
        return 0
    if _CHASSIS_MIC_RE.search(name):
        return 3
    if _NAMED_MIC_RE.search(name):
        return 1
    return 2


def _preferred_mic(mics: list[dict[str, Any]], default_input: int | None) -> int | None:
    """The microphone to record from when none is chosen: the best ranked (`_mic_rank`), the system's default input
    among those, else the first listed."""
    if not mics:
        return None
    best = min(_mic_rank(m["name"]) for m in mics)
    ranked = [m for m in mics if _mic_rank(m["name"]) == best]
    return next((m["index"] for m in ranked if m["index"] == default_input), ranked[0]["index"])


def _default_devices(pa, p) -> tuple[int | None, int | None]:
    """The default microphone's index and the default speakers' WASAPI loopback's (pyaudiowpatch)."""
    mic = loopback = None
    try:
        mic = p.get_default_input_device_info()["index"]
    except Exception:  # noqa: BLE001 - no input device
        pass
    try:
        wasapi = p.get_host_api_info_by_type(pa.paWASAPI)["index"]
        loopback = next((d["index"] for d in p.get_loopback_device_info_generator() if d.get("hostApi") == wasapi), None)
    except Exception:  # noqa: BLE001 - no WASAPI
        pass
    if loopback is None:
        for i in range(p.get_device_count()):
            try:
                if p.get_device_info_by_index(i).get("isLoopbackDevice"):
                    loopback = i
                    break
            except Exception:  # noqa: BLE001
                continue
    return mic, loopback


def _sounddevice_defaults(sd, mics: list[dict[str, Any]], loopbacks: list[dict[str, Any]]) -> tuple[int | None, int | None]:
    """The default microphone's index (`_preferred_mic`, the system's default input breaking ties) and the first
    loopback's (Stereo Mix, say)."""
    try:
        default_input = int(sd.default.device[0])
    except Exception:  # noqa: BLE001 - no default set
        default_input = None
    mic = _preferred_mic(mics, default_input)
    loopback = loopbacks[0]["index"] if loopbacks else None
    return mic, loopback


def _pyaudio_devices() -> dict[str, Any]:
    """The input devices pyaudiowpatch sees (MME, DirectSound, WASAPI and its loopbacks)."""
    pa = _pyaudio()
    p = pa.PyAudio()
    devices: dict[str, Any] = {"backend": "pyaudio", "mics": [], "loopbacks": []}
    try:
        for i in range(p.get_device_count()):
            try:
                info = p.get_device_info_by_index(i)
            except Exception:  # noqa: BLE001
                continue
            channels = int(info.get("maxInputChannels", 0))
            if channels <= 0:
                continue
            try:
                host_api = p.get_host_api_info_by_index(info.get("hostApi"))["name"]
            except Exception:  # noqa: BLE001
                host_api = ""
            device = {
                "index": i,
                "name": _clean_device_name(str(info.get("name", f"Device {i}"))),
                "host_api": host_api,
                "channels": channels,
                "default_samplerate": int(info.get("defaultSampleRate", 44100)),
                "backend": "pyaudio",
            }
            devices["loopbacks" if info.get("isLoopbackDevice") else "mics"].append(device)
        default_mic, devices["default_loopback_index"] = _default_devices(pa, p)
        devices["default_mic_index"] = _preferred_mic(devices["mics"], default_mic)
    finally:
        p.terminate()
    return devices


def _sounddevice_devices() -> dict[str, Any]:
    """The input devices sounddevice sees (its PortAudio has Windows WDM-KS, which finds them when WASAPI doesn't)."""
    sd = _sounddevice()
    devices: dict[str, Any] = {"backend": "sounddevice", "mics": [], "loopbacks": []}
    for i, info in enumerate(sd.query_devices()):
        channels = int(info.get("max_input_channels", 0))
        if channels <= 0:
            continue
        try:
            host_api = sd.query_hostapis(info.get("hostapi"))["name"]
        except Exception:  # noqa: BLE001
            host_api = ""
        name = _clean_device_name(str(info.get("name", f"Device {i}")))
        device = {
            "index": int(info.get("index", i)),
            "name": name,
            "host_api": host_api,
            "channels": channels,
            "default_samplerate": int(info.get("default_samplerate", 44100)),
            "backend": "sounddevice",
        }
        devices["loopbacks" if _LOOPBACK_NAME_RE.search(name) else "mics"].append(device)
    devices["default_mic_index"], devices["default_loopback_index"] = _sounddevice_defaults(
        sd, devices["mics"], devices["loopbacks"]
    )
    return devices


def list_audio_devices() -> dict[str, Any]:
    """The microphones and system-audio (loopback) devices to record from, with the defaults' indexes, and the
    `backend` that sees them: pyaudiowpatch, else (when it's missing or finds no device) sounddevice."""
    try:
        devices = _pyaudio_devices()
    except Exception as exc:  # noqa: BLE001 - not installed, or PortAudio failed: try sounddevice
        logger.info("pyaudiowpatch can't list the audio devices (%s): trying sounddevice", exc)
        devices, error = None, exc
    else:
        if devices["mics"] or devices["loopbacks"]:
            return devices
        logger.info("pyaudiowpatch found no audio device: trying sounddevice (WDM-KS)")
        error = None
    try:
        return _sounddevice_devices()
    except Exception as exc:  # noqa: BLE001
        if devices is not None:  # pyaudiowpatch worked, there's just nothing to record from
            logger.warning("sounddevice can't list the audio devices either: %s", exc)
            return devices
        if isinstance(error, VoiceError) and isinstance(exc, VoiceError):
            raise VoiceError("Audio capture needs pyaudiowpatch or sounddevice: pip install pyaudiowpatch sounddevice") from exc
        raise VoiceError(f"Could not list the audio devices: {error}; {exc}") from exc


def _pcm16(indata: np.ndarray) -> bytes:
    """A sounddevice buffer (float -1..1, or int16) as interleaved int16 PCM bytes."""
    if indata.dtype == np.int16:
        return indata.tobytes()
    return (np.clip(indata, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()


def resample_and_downmix(raw: bytes, src_rate: int, src_channels: int, target_rate: int = TARGET_RATE) -> np.ndarray:
    """Interleaved int16 PCM bytes as mono int16 samples at `target_rate`."""
    if not raw:
        return np.empty(0, dtype=np.int16)
    data = np.frombuffer(raw, dtype=np.int16)
    if src_channels > 1:
        frames = len(data) // src_channels
        mono = data[: frames * src_channels].reshape((frames, src_channels)).astype(np.float32).mean(axis=1)
    else:
        mono = data.astype(np.float32)
    if len(mono) == 0:
        return np.empty(0, dtype=np.int16)
    if src_rate != target_rate:
        length = int(len(mono) * target_rate / src_rate)
        if length <= 0:
            return np.empty(0, dtype=np.int16)
        mono = np.interp(np.linspace(0, len(mono), length, endpoint=False), np.arange(len(mono)), mono)
    return np.clip(mono, -32768, 32767).astype(np.int16)


def mix(mic: np.ndarray, loop: np.ndarray) -> np.ndarray:
    """Two mono int16 streams summed into one, with headroom so they don't clip."""
    if not len(mic):
        return loop
    if not len(loop):
        return mic
    length = max(len(mic), len(loop))
    mixed = np.pad(mic.astype(np.float32), (0, length - len(mic))) * 0.9 + np.pad(loop.astype(np.float32), (0, length - len(loop))) * 0.9
    return np.clip(mixed, -32768, 32767).astype(np.int16)


class DualStreamRecorder:
    """Records the microphone and/or a loopback device into one 16 kHz mono WAV.

    Each stream's callback queues its raw buffers; a writer thread resamples, mixes and writes them as they come.
    A device given as None isn't opened. The devices are opened with `backend` ("pyaudio" or "sounddevice"), else
    with the one `list_audio_devices` lists them from. sounddevice streams are callback ones: WDM-KS can't do
    blocking reads.
    """

    def __init__(
        self, output_path: Path, mic_index: int | None, loopback_index: int | None, backend: str | None = None
    ) -> None:
        self.output_path = output_path
        self.mic_index = mic_index
        self.loopback_index = loopback_index
        self.backend = backend
        self._pa = None
        self._sd = None
        self._streams: list[Any] = []
        self._mic_queue: queue.Queue[bytes] = queue.Queue()
        self._loop_queue: queue.Queue[bytes] = queue.Queue()
        self._mic_format = (TARGET_RATE, 1)
        self._loop_format = (44100, 2)
        self._recording = False
        self._paused = False
        self._stop = threading.Event()
        self._writer: threading.Thread | None = None
        self._started = 0.0
        self._paused_total = 0.0
        self._paused_at = 0.0

    @property
    def is_paused(self) -> bool:
        return self._paused

    def duration(self) -> float:
        """Seconds recorded, leaving out pauses."""
        if not self._recording:
            return 0.0
        now = time.time()
        active = now - self._started - self._paused_total - ((now - self._paused_at) if self._paused else 0.0)
        return max(0.0, active)

    def _open(self, index: int, queue_: queue.Queue[bytes], loopback: bool) -> tuple[int, int]:
        opener = self._open_sounddevice if self.backend == "sounddevice" else self._open_pyaudio
        rate, channels = opener(index, queue_, loopback)
        logger.info(
            "Recording %s (%s device %s, %s Hz, %s ch)",
            "loopback" if loopback else "microphone", self.backend, index, rate, channels,
        )
        return rate, channels

    def _open_pyaudio(self, index: int, queue_: queue.Queue[bytes], loopback: bool) -> tuple[int, int]:
        pa, p = _pyaudio(), self._pa
        info = p.get_device_info_by_index(index)
        rate = int(info.get("defaultSampleRate", 44100 if loopback else TARGET_RATE))
        channels = max(1, int(info.get("maxInputChannels", 2 if loopback else 1)))
        if not loopback:
            channels = min(channels, 2)

        def callback(in_data, _frame_count, _time_info, _status):
            if self._recording and not self._paused and in_data:
                queue_.put(in_data)
            return (None, pa.paContinue)

        stream = p.open(
            format=pa.paInt16,
            channels=channels,
            rate=rate,
            input=True,
            input_device_index=index,
            stream_callback=callback,
            frames_per_buffer=2048,
        )
        stream.start_stream()
        self._streams.append(stream)
        return rate, channels

    def _open_sounddevice(self, index: int, queue_: queue.Queue[bytes], loopback: bool) -> tuple[int, int]:
        info = self._sd.query_devices(index)
        rate = int(info.get("default_samplerate", 44100 if loopback else TARGET_RATE))
        channels = min(2, max(1, int(info.get("max_input_channels", 2 if loopback else 1))))

        def callback(indata, _frames, _time_info, _status):
            if self._recording and not self._paused and len(indata):
                queue_.put(_pcm16(indata))

        stream = self._sd.InputStream(
            device=index, channels=channels, samplerate=rate, dtype="float32", blocksize=2048, callback=callback
        )
        try:
            stream.start()
        except Exception:
            stream.close()
            raise
        self._streams.append(stream)
        return rate, channels

    def start(self) -> None:
        if self.backend is None:
            self.backend = list_audio_devices()["backend"]
        if self.backend == "sounddevice":
            self._sd = _sounddevice()
        else:
            self._pa = _pyaudio().PyAudio()
        self._recording = True
        self._started = time.time()
        errors = []
        if self.mic_index is not None:
            try:
                self._mic_format = self._open(self.mic_index, self._mic_queue, loopback=False)
            except Exception as exc:  # noqa: BLE001 - reported below if nothing opened
                errors.append(f"microphone: {exc}")
        if self.loopback_index is not None:
            try:
                self._loop_format = self._open(self.loopback_index, self._loop_queue, loopback=True)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"system audio: {exc}")
        if not self._streams:
            self._recording = False
            self._release()
            raise VoiceError("Could not open an audio device (" + "; ".join(errors or ["none chosen"]) + ")")
        for error in errors:
            logger.warning("Recording without the %s", error)
        self._writer = threading.Thread(target=self._write, daemon=True)
        self._writer.start()

    def pause(self) -> None:
        if self._recording and not self._paused:
            self._paused = True
            self._paused_at = time.time()

    def resume(self) -> None:
        if self._recording and self._paused:
            self._paused_total += time.time() - self._paused_at
            self._paused = False

    def _release(self) -> None:
        """Close the streams, and pyaudiowpatch's PortAudio."""
        for stream in self._streams:
            try:
                if self.backend == "sounddevice":
                    stream.stop()
                else:
                    stream.stop_stream()
                stream.close()
            except Exception:  # noqa: BLE001
                pass
        self._streams = []
        if self._pa is not None:
            try:
                self._pa.terminate()
            except Exception:  # noqa: BLE001
                pass
            self._pa = None
        self._sd = None

    def stop(self) -> Path:
        """Close the devices and finish the WAV file."""
        self._recording = False
        self._paused = False
        self._stop.set()
        self._release()
        if self._writer and self._writer.is_alive():
            self._writer.join(timeout=5.0)
        return self.output_path

    @staticmethod
    def _drain(queue_: queue.Queue[bytes], rate: int, channels: int) -> np.ndarray:
        chunks = []
        while True:
            try:
                chunk = resample_and_downmix(queue_.get_nowait(), rate, channels)
            except queue.Empty:
                break
            if len(chunk):
                chunks.append(chunk)
        return np.concatenate(chunks) if chunks else np.empty(0, dtype=np.int16)

    def _write(self) -> None:
        with wave.open(str(self.output_path), "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(TARGET_RATE)
            while not self._stop.is_set() or not self._mic_queue.empty() or not self._loop_queue.empty():
                mixed = mix(self._drain(self._mic_queue, *self._mic_format), self._drain(self._loop_queue, *self._loop_format))
                if len(mixed):
                    out.writeframes(mixed.tobytes())
                else:
                    time.sleep(0.05)


def source_devices(source: str, mic_index: int | None, loopback_index: int | None) -> tuple[int | None, int | None]:
    """The microphone and loopback devices `source` records from: the ones chosen, else the defaults."""
    if source not in SOURCES:
        raise VoiceError(f"Unknown audio source: {source}")
    if (source != "loopback" and mic_index is None) or (source != "mic" and loopback_index is None):
        devices = list_audio_devices()
        mic_index = devices.get("default_mic_index") if mic_index is None else mic_index
        loopback_index = devices.get("default_loopback_index") if loopback_index is None else loopback_index
    mic = mic_index if source in ("mic", "mixed") else None
    loop = loopback_index if source in ("loopback", "mixed") else None
    if mic is None and loop is None:
        raise VoiceError("No audio device found for " + ("the microphone" if source == "mic" else "the system audio"))
    return mic, loop


# --- The one recording session ---------------------------------------------------------------------------------


class VoiceSession:
    """The app's single recording: who started it (a note's listen widget), and where it's got to. Once stopped it's
    `processing` till its transcript is done (`finish`); a new recording can't start before then."""

    # Swapped in tests for a recorder that doesn't need audio devices.
    recorder_factory: Callable[[Path, int | None, int | None], Any] = DualStreamRecorder

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._recorder: Any = None
        self.source: str | None = None
        self.owner: dict[str, Any] = {}
        self.started_at: str | None = None
        self.processing = False
        self.stage: str | None = None

    def start(self, source: str, mic_index: int | None, loopback_index: int | None, owner: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            if self._recorder is not None:
                raise SessionBusyError("A recording is already running: stop it before starting another.")
            if self.processing:
                raise SessionBusyError("The last recording is still being transcribed: wait for it to finish.")
            mic, loop = source_devices(source, mic_index, loopback_index)
            recorder = self.recorder_factory(new_recording_path(), mic, loop)
            recorder.start()
            self._recorder = recorder
            self.source = source
            self.owner = dict(owner)
            self.started_at = datetime.datetime.now().replace(microsecond=0).isoformat()
            self.stage = None
        return self.status()

    def _running(self) -> Any:
        if self._recorder is None:
            raise NoSessionError("No recording is running.")
        return self._recorder

    def pause(self) -> dict[str, Any]:
        with self._lock:
            self._running().pause()
        return self.status()

    def resume(self) -> dict[str, Any]:
        with self._lock:
            self._running().resume()
        return self.status()

    def stop(self) -> tuple[Path, str, dict[str, Any]]:
        """Stop capturing: the recorded file, its source and its owner. The session is `processing` from here."""
        with self._lock:
            recorder = self._running()
            self.processing = True
            self.stage = "Finishing the recording..."
            self._recorder = None
            source, owner = self.source or "mic", self.owner
        try:
            path = recorder.stop()
        except Exception:
            self.finish()
            raise
        return path, source, owner

    def set_stage(self, stage: str) -> None:
        self.stage = stage

    def finish(self) -> None:
        """The stopped recording has been transcribed (or failed to be): the session is free again."""
        with self._lock:
            self.processing = False
            self.stage = None
            self.source = None
            self.owner = {}
            self.started_at = None

    def status(self) -> dict[str, Any]:
        recorder = self._recorder
        return {
            "is_recording": recorder is not None,
            "is_paused": bool(recorder is not None and recorder.is_paused),
            "is_processing": self.processing,
            "stage": self.stage,
            "elapsed_seconds": round(recorder.duration(), 2) if recorder is not None else 0.0,
            "source": self.source,
            "started_at": self.started_at,
            "widget_id": self.owner.get("widget_id"),
            "space_id": self.owner.get("space_id"),
            "note_path": self.owner.get("note_path"),
        }


SESSION = VoiceSession()


# --- Transcription and diarization -----------------------------------------------------------------------------

_whisper_model: Any = None
_whisper_model_name: str | None = None
_speaker_session: Any = None
# One transcription at a time: they're CPU-bound, and share the cached models.
_TRANSCRIBE_LOCK = threading.Lock()


def get_whisper_model(name: str | None = None) -> Any:
    """The cached faster-whisper model (`base.en` unless configured), on the CPU in int8."""
    global _whisper_model, _whisper_model_name
    name = name or get_settings().whisper_model
    if _whisper_model is None or _whisper_model_name != name:
        try:
            from faster_whisper import WhisperModel
        except ImportError as exc:
            raise VoiceError("Transcription needs faster-whisper: pip install faster-whisper") from exc
        logger.info("Loading Whisper model %s (CPU, int8)", name)
        _whisper_model = WhisperModel(name, device="cpu", compute_type="int8")
        _whisper_model_name = name
    return _whisper_model


def get_speaker_session() -> Any:
    """The cached ONNX session of the WeSpeaker CAM++ speaker-embedding model, or None if it can't be loaded."""
    global _speaker_session
    if _speaker_session is not None:
        return _speaker_session
    try:
        import onnxruntime as ort

        path = SPEAKER_MODEL_PATH
        if not path.exists():
            from huggingface_hub import hf_hub_download

            path = Path(hf_hub_download(*SPEAKER_MODEL_REPO))
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        _speaker_session = ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
    except Exception as exc:  # noqa: BLE001 - without it, everyone is one speaker
        logger.warning("Speaker embeddings unavailable: %s", exc)
        return None
    return _speaker_session


def format_timestamp(seconds: float) -> str:
    """`MM:SS`, or `HH:MM:SS` from an hour on."""
    m, s = divmod(int(seconds), 60)
    h, m = divmod(m, 60)
    return f"{h:02d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def compute_fbank(signal: np.ndarray, sr: int = TARGET_RATE, n_mels: int = 80, frame_ms: int = 25, shift_ms: int = 10) -> np.ndarray:
    """80-bin log Mel filterbank features (with cepstral mean normalisation), as WeSpeaker CAM++ takes them."""
    signal = np.asarray(signal, dtype=np.float64)
    if sr != TARGET_RATE:
        import scipy.signal

        signal = scipy.signal.resample(signal, int(len(signal) * TARGET_RATE / sr))
        sr = TARGET_RATE
    signal = np.append(signal[0], signal[1:] - 0.97 * signal[:-1])  # pre-emphasis

    frame_len = int(sr * frame_ms / 1000)
    frame_shift = int(sr * shift_ms / 1000)
    if len(signal) < frame_len:
        signal = np.pad(signal, (0, frame_len - len(signal)))
    num_frames = max(1, (len(signal) - frame_len) // frame_shift + 1)
    indices = np.arange(frame_len)[None, :] + (np.arange(num_frames) * frame_shift)[:, None]
    frames = signal[indices] * np.hamming(frame_len)

    nfft = 512
    power = (np.absolute(np.fft.rfft(frames, nfft)) ** 2) / nfft
    high_mel = 2595 * np.log10(1 + (sr / 2) / 700)
    hz = 700 * (10 ** (np.linspace(0, high_mel, n_mels + 2) / 2595) - 1)
    bins = np.floor((nfft + 1) * hz / sr).astype(int)
    fbank = np.zeros((n_mels, nfft // 2 + 1))
    for m in range(1, n_mels + 1):
        left, centre, right = bins[m - 1], bins[m], bins[m + 1]
        for k in range(left, centre):
            fbank[m - 1, k] = (k - left) / (centre - left)
        for k in range(centre, right):
            fbank[m - 1, k] = (right - k) / (right - centre)
    features = power @ fbank.T
    features = np.log(np.where(features == 0, np.finfo(float).eps, features))
    features -= features.mean(axis=0)
    return features.astype(np.float32)


def normalize(vector: np.ndarray) -> np.ndarray:
    vector = np.asarray(vector, dtype=np.float32)
    norm = np.linalg.norm(vector)
    return vector / norm if norm > 1e-6 else vector


def extract_speaker_embedding(chunk: np.ndarray, sr: int) -> np.ndarray | None:
    """A 512-dim L2-normalised CAM++ embedding of the speech in `chunk`; None for under a quarter second."""
    if len(chunk) < int(sr * 0.25):
        return None
    session = get_speaker_session()
    if session is None:
        return None
    try:
        feats = compute_fbank(chunk, sr=sr)[None, :, :]  # (1, frames, 80)
        return normalize(session.run(None, {"feats": feats})[0][0])
    except Exception as exc:  # noqa: BLE001
        logger.warning("Speaker embedding failed: %s", exc)
        return None


def load_audio(path: Path) -> tuple[np.ndarray, int]:
    """Any audio file (WAV, M4A...) decoded as mono float samples, with its sample rate."""
    import av

    with av.open(str(path)) as container:
        stream = container.streams.audio[0]
        sr = stream.rate
        # Downmixed to mono float by FFmpeg, whatever the file's sample format and layout (packed or planar).
        resampler = av.AudioResampler(format="flt", layout="mono", rate=sr)
        chunks = [out.to_ndarray().reshape(-1) for frame in container.decode(stream) for out in resampler.resample(frame)]
        chunks += [out.to_ndarray().reshape(-1) for out in resampler.resample(None)]
    if not chunks:
        return np.empty(0, dtype=np.float32), sr
    return np.concatenate(chunks).astype(np.float32), sr


def save_wav(samples: np.ndarray, sr: int, path: Path) -> None:
    """Float samples (-1..1) saved as a 16-bit mono WAV."""
    pcm = (np.asarray(samples, dtype=np.float32) * 32767.0).clip(-32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(sr)
        out.writeframes(pcm.tobytes())


def cluster_speakers(embeddings: list[np.ndarray]) -> list[int]:
    """Each embedding's speaker, numbered from 1 in the order they first speak (agglomerative, average linkage)."""
    if len(embeddings) < 2:
        return [1] * len(embeddings)
    import scipy.cluster.hierarchy as sch
    import scipy.spatial.distance as ssd

    embs = np.array(embeddings)
    distances = np.clip(1.0 - embs @ embs.T, 0.0, 2.0)
    np.fill_diagonal(distances, 0.0)
    linkage = sch.linkage(ssd.squareform(distances, checks=False), method="average")
    if linkage[-1, 2] < SINGLE_SPEAKER_DISTANCE:
        return [1] * len(embeddings)
    labels = sch.fcluster(linkage, t=CLUSTER_DISTANCE, criterion="distance")
    if len(set(labels)) < 2:
        labels = sch.fcluster(linkage, t=2, criterion="maxclust")
    order: dict[int, int] = {}
    return [order.setdefault(int(label), len(order) + 1) for label in labels]


def _best_segment(segments: list[dict[str, Any]]) -> dict[str, Any] | None:
    low, high = SNIPPET_SECONDS
    return next((s for s in segments if low <= s["end"] - s["start"] <= high), None) or max(
        segments, key=lambda s: s["end"] - s["start"], default=None
    )


def diarize_segments(segments: list[dict[str, Any]], audio_path: Path) -> tuple[list[str], list[dict[str, Any]]]:
    """Who says each segment, and the participants: each speaker's averaged embedding is kept (for tagging later)
    and matched against the voiceprints; one who isn't recognised gets a snippet of their voice to listen to."""
    if not segments:
        return [], []
    stem = audio_path.stem
    try:
        data, sr = load_audio(audio_path)
    except Exception as exc:  # noqa: BLE001 - one unknown speaker, then
        logger.warning("Could not read %s for diarization: %s", audio_path.name, exc)
        data, sr = None, TARGET_RATE

    embeddings, valid = [], []
    if data is not None:
        for i, seg in enumerate(segments):
            emb = extract_speaker_embedding(data[max(0, int(seg["start"] * sr)) : int(seg["end"] * sr)], sr)
            if emb is not None:
                embeddings.append(emb)
                valid.append(i)
    labels = cluster_speakers(embeddings)

    # Segments too short to embed take their neighbour's speaker.
    by_segment = dict(zip(valid, labels))
    assignments: list[int] = []
    for i in range(len(segments)):
        if i in by_segment:
            assignments.append(by_segment[i])
        elif assignments:
            assignments.append(assignments[-1])
        else:
            assignments.append(next((by_segment[j] for j in valid if j > i), 1))

    participants: list[dict[str, Any]] = []
    names: dict[int, str] = {}
    for cid in sorted(set(assignments)):
        cluster_embs = [emb for emb, label in zip(embeddings, labels) if label == cid]
        mean = normalize(np.mean(cluster_embs, axis=0)) if cluster_embs else None
        if mean is not None:
            np.save(str(embeddings_dir() / f"{stem}_{cid}.npy"), mean)
        best = _best_segment([s for s, c in zip(segments, assignments) if c == cid])
        match = identify_speaker(mean) if mean is not None else None
        speaker_id = f"Participant {cid}"
        participant = {
            "speaker_id": speaker_id,
            "display_name": match["name"] if match else speaker_id,
            "cluster_id": cid,
            "audio_stem": stem,
            "is_tagged": match is not None,
            "email": match.get("email", "") if match else "",
            "snippet_url": None,
            "sample_text": best["text"] if best else "",
        }
        if not match and best and data is not None:
            snippet = snippets_dir() / f"{stem}_participant_{cid}.wav"
            try:
                save_wav(data[max(0, int(best["start"] * sr)) : int(best["end"] * sr)], sr, snippet)
                participant["snippet_url"] = snippet_url(snippet.name)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Could not save the snippet of %s: %s", speaker_id, exc)
        names[cid] = participant["display_name"]
        participants.append(participant)
    return [names[c] for c in assignments], participants


def build_dialogue(segments: list[dict[str, Any]], speakers: list[str]) -> str:
    """The segments grouped into speaker turns: `[00:00 - 00:15] **Alice:** ...`, a blank line between turns."""
    turns: list[str] = []
    speaker: str | None = None
    words: list[str] = []
    start = end = 0.0
    for seg, spk in zip(segments, speakers):
        if words and (spk != speaker or seg["start"] - end > TURN_PAUSE_SECONDS):
            turns.append(f"[{format_timestamp(start)} - {format_timestamp(end)}] **{speaker}:** {' '.join(words)}")
            words = []
        if not words:
            start, speaker = seg["start"], spk
        words.append(seg["text"])
        end = seg["end"]
    if words:
        turns.append(f"[{format_timestamp(start)} - {format_timestamp(end)}] **{speaker}:** {' '.join(words)}")
    return "\n\n".join(turns)


def transcribe_audio(path: Path, progress: Callable[[str], None] | None = None) -> dict[str, Any]:
    """Transcribe a recording offline and attribute it to speakers. The transcript is also saved beside it (.txt)."""
    if not path.is_file():
        raise FileNotFoundError(path.name)
    report = progress or (lambda _stage: None)
    settings = get_settings()
    language = settings.whisper_language if settings.whisper_language not in ("", "auto") else None
    with _TRANSCRIBE_LOCK:
        report("Loading the speech model...")
        model = get_whisper_model()
        report("Transcribing with Whisper...")
        generated, info = model.transcribe(
            str(path), beam_size=3, language=language, vad_filter=True, vad_parameters={"min_silence_duration_ms": 500}
        )
        duration = float(getattr(info, "duration", 0.0) or 0.0)
        segments: list[dict[str, Any]] = []
        for seg in generated:
            text = seg.text.strip()
            if text:
                segments.append({"start": float(seg.start), "end": float(seg.end), "text": text})
                report(f"Transcribing with Whisper... ({format_timestamp(seg.end)} of {format_timestamp(duration)})")
        report("Diarizing speakers...")
        speakers, participants = diarize_segments(segments, path)

    full_text = " ".join(s["text"] for s in segments)
    dialogue = build_dialogue(segments, speakers) or full_text
    try:
        path.with_suffix(".txt").write_text(
            f"Recording: {path.name}\nDuration: {format_timestamp(duration)}\n\n{dialogue}\n", encoding="utf-8"
        )
    except OSError as exc:
        logger.warning("Could not save the transcript of %s: %s", path.name, exc)
    return {
        "duration": round(duration, 2),
        "audio_file": path.name,
        "audio_url": audio_url(path.name),
        "participants": participants,
        "dialogue": dialogue,
        "full_text": full_text,
    }


# --- Live (progressive) transcription --------------------------------------------------------------------------
# While a browser records a meeting it also sends a few seconds at a time (a 16 kHz mono WAV, cut at a pause), each
# transcribed at once for a live preview. Nothing is written: the full recording is still uploaded and transcribed
# (and diarized) when it's stopped, and replaces the preview.

# The tail of the transcript so far, given to Whisper as context for the next chunk.
MAX_LIVE_PROMPT_CHARS = 300
# Less audio than this isn't worth loading the model for.
LIVE_MIN_AUDIO_SECONDS = 0.2


def _to_target_rate(mono: np.ndarray, src_rate: int) -> np.ndarray:
    """Mono float samples resampled (linearly) to TARGET_RATE."""
    if src_rate == TARGET_RATE or not len(mono):
        return mono
    length = int(len(mono) * TARGET_RATE / src_rate)
    if length <= 0:
        return np.empty(0, dtype=np.float32)
    return np.interp(np.linspace(0, len(mono), length, endpoint=False), np.arange(len(mono)), mono)


def _decode_audio_bytes(raw: bytes, suffix: str) -> np.ndarray:
    """Audio bytes (a WAV, or anything FFmpeg reads) decoded in memory as 16 kHz mono float32 samples (-1..1)."""
    if suffix.lower() == ".wav":
        try:
            with wave.open(io.BytesIO(raw), "rb") as wav:
                width, rate, channels = wav.getsampwidth(), wav.getframerate(), wav.getnchannels()
                frames = wav.readframes(wav.getnframes())
        except (wave.Error, EOFError, ValueError):
            width = rate = channels = 0  # not a plain PCM WAV (float, extensible...): FFmpeg may still read it
        if width == 2 and rate > 0 and channels > 0:
            return resample_and_downmix(frames, rate, channels, TARGET_RATE).astype(np.float32) / 32768.0
        if width == 1 and rate > 0 and channels > 0:
            data = (np.frombuffer(frames, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
            if channels > 1:
                count = len(data) // channels
                data = data[: count * channels].reshape((count, channels)).mean(axis=1)
            return np.asarray(_to_target_rate(data, rate), dtype=np.float32)
    try:
        import av  # noqa: PLC0415 - only needed for browser recordings

        with av.open(io.BytesIO(raw)) as container:
            if not container.streams.audio:
                raise VoiceError("The audio chunk has no audio stream")
            stream = container.streams.audio[0]
            resampler = av.AudioResampler(format="flt", layout="mono", rate=TARGET_RATE)
            chunks = [out.to_ndarray().reshape(-1) for frame in container.decode(stream) for out in resampler.resample(frame)]
            chunks += [out.to_ndarray().reshape(-1) for out in resampler.resample(None)]
    except VoiceError:
        raise
    except Exception as exc:  # noqa: BLE001 - corrupt or unsupported audio
        raise VoiceError(f"Could not read the audio chunk ({exc})") from exc
    if not chunks:
        return np.empty(0, dtype=np.float32)
    return np.concatenate(chunks).astype(np.float32)


def transcribe_chunk(
    raw: bytes, suffix: str = ".wav", *, offset_seconds: float = 0.0, previous_text: str = ""
) -> dict[str, Any]:
    """A few seconds of a recording in progress, transcribed quickly for a live preview: its segments, timed from the
    start of the recording (`offset_seconds` is where the chunk starts in it). Writes nothing and leaves SESSION be."""
    samples = _decode_audio_bytes(raw, suffix)
    if len(samples) < int(TARGET_RATE * LIVE_MIN_AUDIO_SECONDS):
        return {"segments": [], "text": ""}
    prompt = re.sub(r"\s+", " ", previous_text or "").strip()[-MAX_LIVE_PROMPT_CHARS:] or None
    settings = get_settings()
    language = settings.whisper_language if settings.whisper_language not in ("", "auto") else None
    base = max(0.0, float(offset_seconds))
    segments: list[dict[str, Any]] = []
    with _TRANSCRIBE_LOCK:
        model = get_whisper_model()
        generated, _info = model.transcribe(
            samples,
            beam_size=1,
            language=language,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 350},
            condition_on_previous_text=False,
            initial_prompt=prompt,
            no_speech_threshold=0.6,
            log_prob_threshold=-1.0,
        )
        for seg in generated:  # a generator: the decoding happens here, under the lock
            text = (seg.text or "").strip()
            if text:
                segments.append({"start": round(base + float(seg.start), 2), "end": round(base + float(seg.end), 2), "text": text})
    return {"segments": segments, "text": " ".join(s["text"] for s in segments)}


# --- Contacts and voiceprints ----------------------------------------------------------------------------------


def contact_id(name: str) -> str:
    """A file-name-safe id for a contact's name."""
    slug = re.sub(r"[^\w-]", "_", name.strip().lower())
    return re.sub(r"_+", "_", slug).strip("_") or "contact"


def load_contacts() -> list[dict[str, Any]]:
    path = contacts_file()
    if not path.exists():
        return []
    try:
        contacts = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        logger.warning("Could not read %s: %s", path, exc)
        return []
    return contacts if isinstance(contacts, list) else []


def save_contacts(contacts: list[dict[str, Any]]) -> None:
    path = contacts_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(contacts, indent=2, ensure_ascii=False), encoding="utf-8")


def list_contacts() -> list[dict[str, Any]]:
    """The contacts, each with whether a voiceprint is enrolled for them."""
    folder = voiceprints_dir()
    return [
        {
            "id": c["id"],
            "name": c["name"],
            "email": c.get("email", ""),
            "has_voiceprint": (folder / f"{c['id']}.npy").exists(),
            "sample_count": c.get("sample_count", 0),
        }
        for c in load_contacts()
    ]


def save_contact(name: str, email: str | None = None, embedding: np.ndarray | None = None) -> dict[str, Any]:
    """Create or update a contact by name; an embedding enrols (or, blended 60/40 with the old one, refines) their
    voiceprint."""
    name = name.strip()
    if not name:
        raise ValueError("A name is required")
    contacts = load_contacts()
    cid = contact_id(name)
    existing = next((c for c in contacts if c.get("id") == cid or c.get("name", "").strip().lower() == name.lower()), None)
    if existing:
        cid = existing["id"]
    now = datetime.datetime.now().replace(microsecond=0).isoformat()

    if embedding is not None:
        emb = normalize(embedding)
        path = voiceprints_dir() / f"{cid}.npy"
        if path.exists():
            try:
                emb = normalize(0.6 * np.load(str(path)) + 0.4 * emb)
            except (OSError, ValueError) as exc:
                logger.warning("Replacing the unreadable voiceprint of %s: %s", name, exc)
        np.save(str(path), emb)

    if existing:
        existing["name"] = name
        if email is not None:
            existing["email"] = email.strip()
        existing["updated_at"] = now
        existing["sample_count"] = existing.get("sample_count", 0) + (embedding is not None)
        contact = existing
    else:
        contact = {
            "id": cid,
            "name": name,
            "email": (email or "").strip(),
            "created_at": now,
            "updated_at": now,
            "sample_count": int(embedding is not None),
        }
        contacts.append(contact)
    save_contacts(contacts)
    return contact


def identify_speaker(embedding: np.ndarray | None, threshold: float = MATCH_THRESHOLD) -> dict[str, Any] | None:
    """The enrolled contact whose voiceprint is most like `embedding` (cosine similarity), if it reaches `threshold`."""
    if embedding is None:
        return None
    emb = normalize(embedding)
    if np.linalg.norm(emb) < 1e-6:
        return None
    folder = voiceprints_dir()
    best, best_sim = None, -1.0
    for contact in load_contacts():
        path = folder / f"{contact['id']}.npy"
        if not path.exists():
            continue
        try:
            sim = float(np.dot(emb, normalize(np.load(str(path)))))
        except (OSError, ValueError) as exc:
            logger.warning("Could not read the voiceprint of %s: %s", contact.get("name"), exc)
            continue
        if sim > best_sim:
            best, best_sim = contact, sim
    if best is None or best_sim < threshold:
        return None
    return {**best, "similarity": round(best_sim, 3)}


def _is_named(participant: dict[str, Any], name: str) -> bool:
    """Whether `participant` is tagged as `name` (in any case)."""
    shown = str(participant.get("display_name") or "").strip().lower()
    return bool(participant.get("is_tagged")) and shown == name.strip().lower()


def _clips(participant: dict[str, Any]) -> list[dict[str, Any]]:
    """A participant's voice clips: one per speaker merged into them (see `_merge`), else just their own."""
    if participant.get("snippets"):
        return [dict(clip) for clip in participant["snippets"]]
    return [{key: participant.get(key) for key in ("speaker_id", "cluster_id", "audio_stem", "snippet_url", "sample_text")}]


def _merge(
    participants: list[dict[str, Any]], target: dict[str, Any], names: list[str]
) -> tuple[list[dict[str, Any]], dict[str, Any], list[dict[str, Any]]]:
    """`participants` with `target` and everyone else tagged as one of `names` merged into one entry: the first of them
    in the list, holding all their clips (the diarization can split one voice into several speakers). Returns the list,
    that entry, and who was merged into it."""
    group = [p for p in participants if p is target or any(_is_named(p, name) for name in names)]
    primary = group[0]
    if len(group) > 1:
        primary["snippets"] = [clip for p in group for clip in _clips(p)]
    merged = {id(p) for p in group}
    return [p for p in participants if p is primary or id(p) not in merged], primary, group


def _rename_turns(dialogue: str, names: set[str], new_name: str) -> str:
    for name in names:
        dialogue = dialogue.replace(f"**{name}:**", f"**{new_name}:**")
    return dialogue


def tag_participant(
    block: dict[str, Any], speaker_id: str, alias: str, email: str | None = None
) -> dict[str, Any]:
    """`block` (a listen widget's data) with the participant `speaker_id` named `alias`: their entry is marked tagged
    and their turns in the dialogue renamed. Anyone already tagged as `alias` is the same person, so they're merged into
    one entry (keeping each one's clip). Doesn't touch the contacts (see `enroll_participant`)."""
    alias = alias.strip()
    participants = [dict(p) for p in block.get("participants") or []]
    target = next((p for p in participants if p.get("speaker_id") == speaker_id), None)
    if target is None:
        return block
    old_name = target.get("display_name") or speaker_id
    # Those already tagged as the target's name too are the same person (merged before this, or tagged twice).
    names = [alias, old_name] if target.get("is_tagged") else [alias]
    participants, primary, group = _merge(participants, target, names)
    # Re-tagging as someone else drops the old person's email; tagging the same name again keeps it.
    same = alias.lower()
    kept_email = next(
        (p.get("email") for p in group if p.get("email") and str(p.get("display_name") or "").strip().lower() == same), ""
    )
    renamed = {p.get("display_name") or p.get("speaker_id") for p in group} | {old_name}
    primary.update(display_name=alias, is_tagged=True, email=(email or "").strip() or kept_email)
    dialogue = _rename_turns(str(block.get("dialogue") or ""), renamed, alias)
    return {**block, "participants": participants, "dialogue": dialogue}


def untag_participant(block: dict[str, Any], speaker_id: str) -> dict[str, Any]:
    """`block` with the participant `speaker_id` back to unidentified: named by their speaker id again, untagged, with
    no email, and their turns in the dialogue renamed back. A merged participant stays one speaker, keeping their clips
    (their turns can't be told apart any more). Doesn't touch the contacts or their voiceprints."""
    participants = [dict(p) for p in block.get("participants") or []]
    target = next((p for p in participants if p.get("speaker_id") == speaker_id), None)
    if target is None:
        return block
    old_name = target.get("display_name") or speaker_id
    participants, primary, group = _merge(participants, target, [old_name] if target.get("is_tagged") else [])
    renamed = {p.get("display_name") or p.get("speaker_id") for p in group}
    primary.update(display_name=primary["speaker_id"], is_tagged=False, email="")
    dialogue = _rename_turns(str(block.get("dialogue") or ""), renamed, primary["speaker_id"])
    return {**block, "participants": participants, "dialogue": dialogue}


def has_untagged(block: dict[str, Any]) -> bool:
    return any(not p.get("is_tagged") for p in block.get("participants") or [])


def enroll_participant(alias: str, email: str | None, audio_stem: str | None, cluster_id: int | None) -> dict[str, Any]:
    """Save `alias` as a contact, enrolling the voiceprint of their cluster in the recording `audio_stem` if it was
    kept (see `diarize_segments`)."""
    embedding = None
    if audio_stem and cluster_id is not None and _FILE_NAME_RE.match(audio_stem):
        path = embeddings_dir() / f"{audio_stem}_{cluster_id}.npy"
        if path.exists():
            try:
                embedding = np.load(str(path))
            except (OSError, ValueError) as exc:
                logger.warning("Could not read %s: %s", path.name, exc)
    return save_contact(alias, email=email, embedding=embedding)


# --- The listen block in a note --------------------------------------------------------------------------------

LISTEN_FENCE = re.compile(r"^ {0,3}```listen[ \t]*\r?\n(.*?)\r?\n {0,3}```[ \t]*$", re.MULTILINE | re.DOTALL)


def listen_block_markdown(data: dict[str, Any]) -> str:
    """A listen widget's data as its fenced block: JSON on one line, with no backtick to end the fence early."""
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("`", "\\u0060")
    return f"```listen\n{text}\n```"


def update_listen_block(content: str, widget_id: str, update: Callable[[dict[str, Any]], dict[str, Any]]) -> str | None:
    """`content` with the listen block whose `id` is `widget_id` passed through `update`; None if there's no such block."""
    for match in LISTEN_FENCE.finditer(content):
        try:
            data = json.loads(match.group(1))
        except ValueError:
            continue
        if isinstance(data, dict) and data.get("id") == widget_id:
            return content[: match.start()] + listen_block_markdown(update(data)) + content[match.end() :]
    return None


def completed_block(widget_id: str, source: str, result: dict[str, Any]) -> dict[str, Any]:
    """A listen widget's data once its recording is transcribed."""
    return {
        "id": widget_id,
        "status": "completed",
        "source": source,
        "recorded_at": datetime.datetime.now().replace(microsecond=0).isoformat(),
        **result,
    }


# --- Meeting titles -----------------------------------------------------------------------------------------------
# A meeting note made with "auto-title" is renamed after its topic once its recording is transcribed.

MEETING_TITLE_MIN_CHARS = 15
MEETING_TITLE_MIN_WORDS = 3
MEETING_TITLE_EXCERPT_CHARS = 4000
MEETING_TITLE_MAX_CHARS = 80
MEETING_TITLE_GEMINI_TIMEOUT = 15
MEETING_TITLE_CLAUDE_TIMEOUT = 20
MEETING_TITLE_PROMPT = (
    "Below is the transcript of a meeting. Reply with a concise title of 3 to 7 words describing its main topic. "
    "Plain text only: no quotes, no trailing punctuation, no markdown, nothing else.\n\n"
    "Transcript:\n{transcript}\n"
)


_MONTHS = (
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)


def fallback_meeting_title(recorded_at: str | datetime.datetime | None = None) -> str:
    """A meeting note's title when none can be generated: "Untitled Meeting on 29 December 2026, 17:47" (English month
    names whatever the system locale). `recorded_at` is an ISO date-time or a datetime; now when missing or invalid."""
    dt = recorded_at if isinstance(recorded_at, datetime.datetime) else None
    if isinstance(recorded_at, str):
        try:
            dt = datetime.datetime.fromisoformat(recorded_at)
        except ValueError:
            dt = None
    dt = dt or datetime.datetime.now()
    return f"Untitled Meeting on {dt.day} {_MONTHS[dt.month - 1]} {dt.year}, {dt:%H:%M}"


def transcript_long_enough(transcript: str | None) -> bool:
    """Whether a transcript says enough (at least 3 words, 15 characters) to name its meeting after."""
    text = re.sub(r"\s+", " ", transcript or "").strip()
    return len(text) >= MEETING_TITLE_MIN_CHARS and len(text.split()) >= MEETING_TITLE_MIN_WORDS


def clean_meeting_title(reply: str | None) -> str | None:
    """A model's reply as a title: its first non-blank line without quotes, markdown or trailing punctuation, at most
    80 characters; None when less than 3 characters are left."""
    line = next((line.strip() for line in (reply or "").splitlines() if line.strip()), "")
    previous = None
    while line != previous:
        previous = line
        line = line.strip().strip("\"'`“”‘’").lstrip("#*:- ").rstrip("*.,;: ")
        line = re.sub(r"^title\s*:\s*", "", line, flags=re.IGNORECASE)
    line = re.sub(r"\s+", " ", line).strip()
    line = line[:MEETING_TITLE_MAX_CHARS].rstrip(" .,;:")
    return line if len(line) >= 3 else None


def _fast_gemini_model(models: dict[str, str]) -> str | None:
    """The quickest of the Gemini API models: a `hydrogen` or `flash` one, else the first."""
    values = list(models.values())
    for hint in ("hydrogen", "flash"):
        for model in values:
            if hint in model.lower():
                return model
    return values[0] if values else None


def _complete_title(prompt: str, settings: Any = None) -> str | None:
    """A title from `prompt`: the Gemini API (when its key is set) or else the Claude CLI's `haiku`, its reply passed
    through `clean_meeting_title`; None if neither is available or the model fails. Never raises."""
    try:
        settings = settings or get_settings()
        if settings.gemini_api_key is not None:
            import agent  # noqa: PLC0415 - heavy, and imported lazily so voice stays light
            import litellm  # noqa: PLC0415
            import model_catalog  # noqa: PLC0415

            model = _fast_gemini_model(model_catalog.active_gemini_api_models(agent.GEMINI_API_MODELS, settings))
            if model is None:
                return None
            response = litellm.completion(
                model=model,
                api_key=settings.gemini_api_key.get_secret_value(),
                messages=[{"role": "user", "content": prompt}],
                max_tokens=40,
                temperature=0.2,
                timeout=MEETING_TITLE_GEMINI_TIMEOUT,
            )
            return clean_meeting_title(response.choices[0].message.content)
        import shutil  # noqa: PLC0415
        import subprocess  # noqa: PLC0415

        claude_bin = shutil.which("claude")
        if not claude_bin:
            return None
        import agent  # noqa: PLC0415

        # The prompt goes on stdin: a `claude.cmd` shim on Windows mangles long or multi-line arguments.
        completed = subprocess.run(
            [claude_bin, "-p", "--model", "haiku", "--output-format", "text", "--no-session-persistence", "--tools", ""],
            input=prompt,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=agent._claude_env(),
            timeout=MEETING_TITLE_CLAUDE_TIMEOUT,
        )
        if completed.returncode != 0:
            logger.warning("The Claude CLI could not suggest a title (exit code %s)", completed.returncode)
            return None
        return clean_meeting_title(completed.stdout)
    except Exception as exc:  # noqa: BLE001 - best effort: a provider error, a timeout, a missing CLI...
        logger.warning("Could not suggest a title: %s", type(exc).__name__)
        return None


def generate_meeting_title(transcript: str, settings: Any = None) -> str | None:
    """A 3-7 word title for the meeting `transcript` is about, from the Gemini API (when its key is set) or else the
    Claude CLI; None if the transcript is too short, neither is available, or the model fails. Never raises."""
    if not transcript_long_enough(transcript):
        return None
    prompt = MEETING_TITLE_PROMPT.format(transcript=transcript.strip()[:MEETING_TITLE_EXCERPT_CHARS])
    return _complete_title(prompt, settings=settings)


# --- Suggested note titles (phase-25, feedback round 4) -------------------------------------------------------------
# The "suggest title" button beside a note's title names the note after what it says: its prose, plus the transcript
# of any recording in it. Widgets whose block is opaque JSON (a whiteboard, a spreadsheet...) say nothing to a model.

NOTE_TITLE_PROMPT = (
    "Below is the content of a note (which may include meeting notes or a transcript). "
    "Reply with a concise title of 3 to 7 words describing its main subject. "
    "Plain text only: no quotes, no trailing punctuation, no markdown, nothing else.\n\n"
    "Note:\n{content}\n"
)
OPAQUE_WIDGET_FENCES = frozenset({"whiteboard", "spreadsheet", "pdf", "illustration"})
_FENCE_OPEN = re.compile(r"^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)")
_DIALOGUE_STAMP = re.compile(r"\[\d{1,2}(?::\d{2}){1,2}\s*-\s*\d{1,2}(?::\d{2}){1,2}\]\s*")


def _listen_text(payload: str) -> str:
    """The transcript in a listen block's JSON: its dialogue (without timestamps or bold), else its full text."""
    try:
        data = json.loads(payload)
    except ValueError:
        return ""
    if not isinstance(data, dict):
        return ""
    dialogue = data.get("dialogue")
    if isinstance(dialogue, str) and dialogue.strip():
        return _DIALOGUE_STAMP.sub("", dialogue).replace("**", "")
    full_text = data.get("full_text")
    return full_text if isinstance(full_text, str) else ""


def _normalized(text: str) -> str:
    """`text` with each line's whitespace collapsed and blank lines dropped."""
    lines = (re.sub(r"\s+", " ", line).strip() for line in text.splitlines())
    return "\n".join(line for line in lines if line)


def extract_title_source(content: str) -> str:
    """What a note says, to title it after: its prose, then the transcript of each recording (```listen block) in it.
    The JSON of whiteboard, spreadsheet, PDF and illustration blocks is left out; other fenced blocks (code) are kept."""
    prose: list[str] = []
    transcripts: list[str] = []
    lines = (content or "").splitlines()
    i = 0
    while i < len(lines):
        match = _FENCE_OPEN.match(lines[i])
        if not match:
            prose.append(lines[i])
            i += 1
            continue
        fence, info = match.group(1), match.group(2).lower()
        closing = re.compile(rf"^ {{0,3}}{re.escape(fence[0])}{{{len(fence)},}}[ \t]*$")
        body: list[str] = []
        i += 1
        while i < len(lines) and not closing.match(lines[i]):
            body.append(lines[i])
            i += 1
        i += 1  # past the closing fence (or the end of an unclosed block)
        if info == "listen":
            transcripts.append(_listen_text("\n".join(body)))
        elif info not in OPAQUE_WIDGET_FENCES:
            prose.extend(body)
    return _normalized("\n".join([*prose, *transcripts]))


def generate_note_title(content: str, settings: Any = None) -> str | None:
    """A 3-7 word title for what the note `content` is about (see `extract_title_source`), from the Gemini API or the
    Claude CLI like a meeting's; None if the note says too little, no model is available, or it fails. Never raises."""
    try:
        source = extract_title_source(content)
    except Exception as exc:  # noqa: BLE001 - never raise to the caller
        logger.warning("Could not read a note to title it: %s", type(exc).__name__)
        return None
    if not transcript_long_enough(source):
        return None
    return _complete_title(NOTE_TITLE_PROMPT.format(content=source[:MEETING_TITLE_EXCERPT_CHARS]), settings=settings)
