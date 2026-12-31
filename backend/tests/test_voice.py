"""Voice notes (voice.py and /api/voice/*), with no audio device, Whisper model or ONNX session: the recorder, the
transcriber and the speaker embeddings are swapped for fakes."""

import json
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient

import file_layer
import main
import voice


@pytest.fixture
def client(notes_dir, monkeypatch):
    monkeypatch.setattr(main, "init_db", lambda: None)
    with TestClient(main.app) as client:
        yield client


class FakeRecorder:
    """Writes a second of silence where a recording would go."""

    def __init__(self, output_path: Path, mic_index, loopback_index):
        self.output_path = output_path
        self.devices = (mic_index, loopback_index)
        self.is_paused = False

    def start(self):
        voice.save_wav(np.zeros(voice.TARGET_RATE, dtype=np.float32), voice.TARGET_RATE, self.output_path)

    def pause(self):
        self.is_paused = True

    def resume(self):
        self.is_paused = False

    def duration(self):
        return 1.5

    def stop(self):
        return self.output_path


FAKE_RESULT = {
    "duration": 48.5,
    "participants": [
        {"speaker_id": "Participant 1", "display_name": "Alice", "is_tagged": True, "email": "alice@example.com", "cluster_id": 1},
        {"speaker_id": "Participant 2", "display_name": "Participant 2", "is_tagged": False, "cluster_id": 2, "audio_stem": "x", "sample_text": "Frame 12."},
    ],
    "dialogue": "[00:00 - 00:15] **Alice:** Hello.\n\n[00:16 - 00:30] **Participant 2:** Let's review `frame 12`.",
    "full_text": "Hello. Let's review `frame 12`.",
}


@pytest.fixture
def session(monkeypatch):
    """A fresh recording session, recording with FakeRecorder from the devices asked for (or 0, 9 by default)."""
    fresh = voice.VoiceSession()
    fresh.recorder_factory = FakeRecorder
    monkeypatch.setattr(voice, "SESSION", fresh)
    monkeypatch.setattr(
        voice,
        "source_devices",
        lambda source, mic, loop: (
            (0 if mic is None else mic) if source in ("mic", "mixed") else None,
            (9 if loop is None else loop) if source in ("loopback", "mixed") else None,
        ),
    )

    def fake_transcribe(path, progress=None):
        if progress:
            progress("Transcribing with Whisper...")
        return {**FAKE_RESULT, "audio_file": path.name, "audio_url": voice.audio_url(path.name)}

    monkeypatch.setattr(voice, "transcribe_audio", fake_transcribe)
    return fresh


def write_note(notes_dir: Path, path: str, body: str) -> None:
    file_layer.write_note(path, body, {"title": "Meeting", "state": "draft"}, "write_directly", notes_dir=notes_dir)


IDLE_BLOCK = '```listen\n{"id":"lw_abc","status":"idle","source":"mic"}\n```'


# --- Devices ------------------------------------------------------------------------------------------------------


class FakePyAudio:
    DEVICES = [
        {"index": 0, "name": "Microphone (USB)", "maxInputChannels": 1, "defaultSampleRate": 48000, "hostApi": 0},
        {"index": 1, "name": "Speakers (Realtek)", "maxInputChannels": 0, "defaultSampleRate": 48000, "hostApi": 0},
        {"index": 2, "name": "Speakers (Realtek) [Loopback]", "maxInputChannels": 2, "defaultSampleRate": 48000, "hostApi": 1, "isLoopbackDevice": True},
    ]

    def get_device_count(self):
        return len(self.DEVICES)

    def get_device_info_by_index(self, i):
        return self.DEVICES[i]

    def get_host_api_info_by_index(self, i):
        return {"name": ["MME", "Windows WASAPI"][i]}

    def get_host_api_info_by_type(self, _type):
        return {"index": 1}

    def get_loopback_device_info_generator(self):
        return (d for d in self.DEVICES if d.get("isLoopbackDevice"))

    def get_default_input_device_info(self):
        return self.DEVICES[0]

    def terminate(self):
        pass


def test_list_audio_devices_splits_mics_and_loopbacks(monkeypatch):
    monkeypatch.setattr(voice, "_pyaudio", lambda: SimpleNamespace(PyAudio=FakePyAudio, paWASAPI=13))

    devices = voice.list_audio_devices()

    assert [d["name"] for d in devices["mics"]] == ["Microphone (USB)"]  # an output-only device isn't listed
    assert [d["name"] for d in devices["loopbacks"]] == ["Speakers (Realtek) [Loopback]"]
    assert devices["loopbacks"][0]["host_api"] == "Windows WASAPI"
    assert devices["default_mic_index"] == 0
    assert devices["default_loopback_index"] == 2


def test_devices_endpoint(client, monkeypatch):
    monkeypatch.setattr(voice, "_pyaudio", lambda: SimpleNamespace(PyAudio=FakePyAudio, paWASAPI=13))
    response = client.get("/api/voice/devices")
    assert response.status_code == 200
    assert response.json()["default_loopback_index"] == 2


def test_devices_endpoint_without_pyaudio_or_sounddevice_is_503(client, monkeypatch):
    def missing():
        raise voice.VoiceError("Audio capture needs a library")

    monkeypatch.setattr(voice, "_pyaudio", missing)
    monkeypatch.setattr(voice, "_sounddevice", missing)
    response = client.get("/api/voice/devices")
    assert response.status_code == 503
    assert "pyaudiowpatch or sounddevice" in response.json()["detail"]


class EmptyPyAudio(FakePyAudio):
    """PortAudio's MME, DirectSound and WASAPI finding nothing."""

    DEVICES = []

    def get_default_input_device_info(self):
        raise OSError("No Default Input Device Available")


class FakeInputStream:
    """A sounddevice callback stream: `feed` plays as the device delivering a buffer."""

    opened: list["FakeInputStream"] = []

    def __init__(self, device, channels, samplerate, dtype, blocksize, callback):
        self.device, self.channels, self.samplerate, self.dtype = device, channels, samplerate, dtype
        self.callback = callback
        self.started = self.closed = False
        FakeInputStream.opened.append(self)

    def feed(self, samples: np.ndarray):
        self.callback(samples.astype(np.float32).reshape(-1, self.channels), len(samples), None, None)

    def start(self):
        self.started = True

    def stop(self):
        self.started = False

    def close(self):
        self.closed = True


class FakeSoundDevice:
    """sounddevice as it is on a machine where only WDM-KS finds the hardware."""

    DEVICES = [
        {"index": 0, "name": "FrontMic (Realtek HD Audio Front Mic input)", "hostapi": 0, "max_input_channels": 2, "max_output_channels": 0, "default_samplerate": 44100.0},
        {"index": 1, "name": "Speakers (Realtek HD Audio output)", "hostapi": 0, "max_input_channels": 0, "max_output_channels": 2, "default_samplerate": 44100.0},
        {"index": 2, "name": "Stereo Mix (Realtek HD Audio Stereo input)", "hostapi": 0, "max_input_channels": 2, "max_output_channels": 0, "default_samplerate": 48000.0},
        {"index": 3, "name": "Microphone (Canyon CNS-CWC5 Microphone)", "hostapi": 0, "max_input_channels": 1, "max_output_channels": 0, "default_samplerate": 16000.0},
    ]
    default = SimpleNamespace(device=[-1, 1])  # no default input
    InputStream = FakeInputStream

    @classmethod
    def query_devices(cls, index=None):
        return cls.DEVICES if index is None else cls.DEVICES[index]

    @staticmethod
    def query_hostapis(index):
        return {"name": "Windows WDM-KS"}


@pytest.fixture
def wdm_ks_only(monkeypatch):
    """pyaudiowpatch finds no device; sounddevice (WDM-KS) finds them all."""
    FakeInputStream.opened = []
    monkeypatch.setattr(voice, "_pyaudio", lambda: SimpleNamespace(PyAudio=EmptyPyAudio, paWASAPI=13))
    monkeypatch.setattr(voice, "_sounddevice", lambda: FakeSoundDevice)


def test_devices_fall_back_to_sounddevice_when_pyaudio_finds_none(wdm_ks_only):
    devices = voice.list_audio_devices()

    assert devices["backend"] == "sounddevice"
    # Stereo Mix records the system audio; an output-only device isn't listed.
    assert [d["name"] for d in devices["loopbacks"]] == ["Stereo Mix (Realtek HD Audio Stereo input)"]
    assert [d["index"] for d in devices["mics"]] == [0, 3]
    assert devices["mics"][1] == {
        "index": 3,
        "name": "Microphone (Canyon CNS-CWC5 Microphone)",
        "host_api": "Windows WDM-KS",
        "channels": 1,
        "default_samplerate": 16000,
        "backend": "sounddevice",
    }
    # No default input set: the one named a microphone.
    assert devices["default_mic_index"] == 3
    assert devices["default_loopback_index"] == 2


def test_sounddevice_default_skips_an_unplugged_front_mic_for_a_usb_one(wdm_ks_only, monkeypatch):
    # The system's default input is the chassis FrontMic (silent with nothing plugged in): the Canyon mic wins.
    monkeypatch.setattr(FakeSoundDevice, "default", SimpleNamespace(device=[0, 1]))
    assert voice.list_audio_devices()["default_mic_index"] == 3


def test_sounddevice_default_input_breaks_ties(wdm_ks_only, monkeypatch):
    usb = {"index": 4, "name": "Microphone (USB Audio Device)", "hostapi": 0, "max_input_channels": 1, "default_samplerate": 48000.0}
    monkeypatch.setattr(FakeSoundDevice, "DEVICES", [*FakeSoundDevice.DEVICES, usb])
    monkeypatch.setattr(FakeSoundDevice, "default", SimpleNamespace(device=[4, 1]))
    assert voice.list_audio_devices()["default_mic_index"] == 4


def test_sounddevice_front_mic_is_the_default_when_alone(wdm_ks_only, monkeypatch):
    monkeypatch.setattr(FakeSoundDevice, "DEVICES", FakeSoundDevice.DEVICES[:3])
    assert voice.list_audio_devices()["default_mic_index"] == 0


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("Headset (@System32\\drivers\\bthhfenum.sys,#2;%1 Hands-Free%0\n;(MOMENTUM 4))", "Headset (MOMENTUM 4)"),
        ("Microphone (Canyon CNS-CWC5 Microphone)", "Microphone (Canyon CNS-CWC5 Microphone)"),
        ("Stereo Mix\n(Realtek)", "Stereo Mix (Realtek)"),
    ],
)
def test_device_names_are_cleaned(raw, clean):
    assert voice._clean_device_name(raw) == clean


@pytest.mark.parametrize(
    ("names", "expected"),
    [
        (["FrontMic (Realtek)", "Microphone (Canyon CNS-CWC5 Microphone)"], 1),
        (["Line In (Realtek)", "Headset (MOMENTUM 4)"], 1),
        (["Aux (Realtek)", "Microphone (Realtek)"], 1),
        (["Headset (MOMENTUM 4)", "Microphone (USB Webcam)"], 1),
        (["FrontMic (Realtek)", "Line In (Realtek)"], 0),
    ],
)
def test_preferred_mic_ranks_dedicated_mics_over_chassis_jacks(names, expected):
    mics = [{"index": i, "name": name} for i, name in enumerate(names)]
    assert voice._preferred_mic(mics, None) == expected
    assert voice._preferred_mic([], 0) is None


@pytest.mark.parametrize("name", ["Wave Out Mix", "What U Hear (Sound Blaster)", "Loopback (VB-Audio)", "StereoMix"])
def test_sounddevice_loopbacks_are_told_by_name(wdm_ks_only, monkeypatch, name):
    device = {"index": 0, "name": name, "hostapi": 0, "max_input_channels": 2, "default_samplerate": 48000.0}
    monkeypatch.setattr(FakeSoundDevice, "DEVICES", [device])

    devices = voice.list_audio_devices()

    assert devices["mics"] == [] and devices["default_mic_index"] is None
    assert [d["name"] for d in devices["loopbacks"]] == [name]


def test_devices_fall_back_to_sounddevice_without_pyaudio(wdm_ks_only, monkeypatch):
    def missing():
        raise voice.VoiceError("Audio capture needs pyaudiowpatch")

    monkeypatch.setattr(voice, "_pyaudio", missing)
    assert voice.list_audio_devices()["backend"] == "sounddevice"


def test_pyaudio_devices_are_kept_when_it_finds_some(monkeypatch):
    monkeypatch.setattr(voice, "_pyaudio", lambda: SimpleNamespace(PyAudio=FakePyAudio, paWASAPI=13))
    monkeypatch.setattr(voice, "_sounddevice", lambda: pytest.fail("sounddevice isn't needed"))
    assert voice.list_audio_devices()["backend"] == "pyaudio"


def test_source_devices_defaults_come_from_the_fallback(wdm_ks_only):
    assert voice.source_devices("mic", None, None) == (3, None)
    assert voice.source_devices("loopback", None, None) == (None, 2)
    assert voice.source_devices("mixed", 0, None) == (0, 2)


def test_sounddevice_recording_lifecycle(wdm_ks_only, tmp_path):
    output = tmp_path / "rec.wav"
    recorder = voice.DualStreamRecorder(output, 3, 2)
    recorder.start()

    assert recorder.backend == "sounddevice"
    mic, loop = FakeInputStream.opened
    assert (mic.device, mic.channels, mic.samplerate, mic.dtype) == (3, 1, 16000, "float32")
    assert (loop.device, loop.channels, loop.samplerate) == (2, 2, 48000)
    assert mic.started and loop.started

    mic.feed(np.full(1600, 0.5))  # 0.1 s at 16 kHz
    loop.feed(np.full(4800 * 2, 0.25))  # 0.1 s of stereo at 48 kHz
    recorder.pause()
    mic.feed(np.full(16000, 0.5))  # not recorded
    assert recorder.is_paused
    recorder.resume()
    mic.feed(np.full(1600, -0.5))

    assert recorder.stop() == output
    assert mic.closed and loop.closed and not mic.started
    with wave.open(str(output)) as wav:
        assert (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) == (1, 2, voice.TARGET_RATE)
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype=np.int16)
    assert 3200 <= len(samples) <= 3200 + 1600  # the paused second left out
    assert samples.max() > 0 and samples.min() < 0


def test_sounddevice_recording_without_any_device_opening_fails(wdm_ks_only, tmp_path, monkeypatch):
    def broken(self):
        raise RuntimeError("Error opening InputStream")

    monkeypatch.setattr(FakeInputStream, "start", broken)
    recorder = voice.DualStreamRecorder(tmp_path / "rec.wav", 3, None, backend="sounddevice")

    with pytest.raises(voice.VoiceError, match="Error opening InputStream"):
        recorder.start()
    assert FakeInputStream.opened[0].closed
    assert recorder.duration() == 0.0


# --- The single recording -----------------------------------------------------------------------------------------


def test_second_start_is_refused_while_recording(client, session):
    first = client.post("/api/voice/recording/start", json={"source": "mic", "widget_id": "lw_one", "note_path": "a.md"})
    assert first.status_code == 200
    assert first.json()["is_recording"] is True
    assert first.json()["widget_id"] == "lw_one"

    second = client.post("/api/voice/recording/start", json={"source": "mic", "widget_id": "lw_two"})
    assert second.status_code == 409

    status = client.get("/api/voice/recording/status").json()
    assert status["widget_id"] == "lw_one"
    assert status["note_path"] == "a.md"
    assert status["source"] == "mic"
    assert status["elapsed_seconds"] == 1.5


def test_start_records_from_the_source_devices(client, session):
    client.post("/api/voice/recording/start", json={"source": "mixed", "widget_id": "lw_one", "mic_device_index": 3})
    assert session._recorder.devices == (3, 9)


def test_start_takes_the_short_device_index_names(client, session):
    body = {"source": "mixed", "widget_id": "lw_one", "mic_index": 5, "loopback_index": 7}
    assert client.post("/api/voice/recording/start", json=body).status_code == 200
    assert session._recorder.devices == (5, 7)


def test_start_is_refused_while_the_last_recording_is_transcribed(client, session):
    client.post("/api/voice/recording/start", json={"widget_id": "lw_one"})
    session.stop()  # stopped, not finished: still processing

    response = client.post("/api/voice/recording/start", json={"widget_id": "lw_two"})
    assert response.status_code == 409
    assert "transcribed" in response.json()["detail"]
    assert client.get("/api/voice/recording/status").json()["is_processing"] is True


def test_pause_and_resume(client, session):
    assert client.post("/api/voice/recording/pause").status_code == 409  # nothing to pause
    client.post("/api/voice/recording/start", json={"widget_id": "lw_one"})

    assert client.post("/api/voice/recording/pause").json()["is_paused"] is True
    assert client.post("/api/voice/recording/resume").json()["is_paused"] is False


def test_start_with_an_unknown_space_is_404(client, session):
    response = client.post("/api/voice/recording/start", json={"widget_id": "lw_one", "space_id": 999})
    assert response.status_code == 404
    assert client.get("/api/voice/recording/status").json()["is_recording"] is False


def test_bad_widget_id_is_refused(client, session):
    response = client.post("/api/voice/recording/start", json={"widget_id": "../evil"})
    assert response.status_code == 422


def test_stop_without_a_recording_is_409(client, session):
    assert client.post("/api/voice/recording/stop").status_code == 409


def test_stop_transcribes_and_writes_the_result_into_the_note(client, session, notes_dir):
    write_note(notes_dir, "Meetings/Review.md", f"# Review\n\n{IDLE_BLOCK}\n\nAfter the widget.\n")
    client.post("/api/voice/recording/start", json={"source": "mic", "widget_id": "lw_abc", "note_path": "Meetings/Review.md"})

    response = client.post("/api/voice/recording/stop")

    assert response.status_code == 200
    result = response.json()
    assert result["id"] == "lw_abc"
    assert result["status"] == "completed"
    assert result["note_updated"] is True
    assert result["audio_url"] == f"/api/voice/audio/{result['audio_file']}"
    assert result["participants"][0]["display_name"] == "Alice"

    content = file_layer.read_note("Meetings/Review.md", notes_dir=notes_dir)["content"]
    assert content.startswith("# Review\n\n```listen\n")
    assert content.endswith("\n```\n\nAfter the widget.\n")
    match = voice.LISTEN_FENCE.search(content)
    block = json.loads(match.group(1))
    assert block["dialogue"] == FAKE_RESULT["dialogue"]
    assert "`" not in match.group(1)  # escaped, so the fence can't end early

    # Free again for the next recording.
    status = client.get("/api/voice/recording/status").json()
    assert status["is_recording"] is False and status["is_processing"] is False
    assert client.post("/api/voice/recording/start", json={"widget_id": "lw_next"}).status_code == 200


def test_stop_without_the_block_in_the_note_still_returns_the_result(client, session, notes_dir):
    write_note(notes_dir, "Other.md", "No widget here.")
    client.post("/api/voice/recording/start", json={"widget_id": "lw_gone", "note_path": "Other.md"})

    result = client.post("/api/voice/recording/stop").json()

    assert result["note_updated"] is False
    assert result["dialogue"] == FAKE_RESULT["dialogue"]
    assert file_layer.read_note("Other.md", notes_dir=notes_dir)["content"] == "No widget here."


def test_failed_transcription_frees_the_session(client, session, monkeypatch):
    def broken(path, progress=None):
        raise RuntimeError("model download failed")

    monkeypatch.setattr(voice, "transcribe_audio", broken)
    client.post("/api/voice/recording/start", json={"widget_id": "lw_one"})

    response = client.post("/api/voice/recording/stop")

    assert response.status_code == 500
    assert "model download failed" in response.json()["detail"]
    assert client.get("/api/voice/recording/status").json()["is_processing"] is False


# --- Uploads and audio files --------------------------------------------------------------------------------------


def test_transcribe_upload_makes_a_voice_note_in_the_inbox(client, session, notes_dir):
    response = client.post("/api/voice/transcribe", files={"file": ("phone.m4a", b"fake audio", "audio/mp4")})

    assert response.status_code == 200
    result = response.json()
    assert result["source"] == "upload"
    assert result["audio_file"].endswith(".m4a")
    path = result["note_path"]
    assert path.startswith("Inbox/Voice_") and path.endswith(".md")
    note = file_layer.read_note(path, notes_dir=notes_dir)
    assert note["frontmatter"]["source"] == "voice"
    assert note["frontmatter"]["type"] == "capture"
    assert json.loads(voice.LISTEN_FENCE.search(note["content"]).group(1))["id"] == result["id"]


def test_transcribe_upload_appends_to_a_note(client, session, notes_dir):
    write_note(notes_dir, "Call.md", "Notes from the call.")
    response = client.post(
        "/api/voice/transcribe", data={"note_path": "Call.md"}, files={"file": ("call.wav", b"RIFF", "audio/wav")}
    )
    assert response.status_code == 200
    content = file_layer.read_note("Call.md", notes_dir=notes_dir)["content"]
    assert content.startswith("Notes from the call.\n\n```listen\n")


def test_transcribe_upload_updates_existing_widget_block(client, session, notes_dir):
    write_note(notes_dir, "Meetings/Review.md", f"# Review\n\n{IDLE_BLOCK}\n\nAfter the widget.\n")

    response = client.post(
        "/api/voice/transcribe",
        data={"note_path": "Meetings/Review.md", "widget_id": "lw_abc", "source": "mixed"},
        files={"file": ("recording.webm", b"fake webm", "audio/webm")},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["id"] == "lw_abc"
    assert result["source"] == "mixed"
    assert result["status"] == "completed"
    assert result["note_updated"] is True
    assert result["note_path"] == "Meetings/Review.md"
    assert result["audio_file"].endswith(".webm")

    # Written into the widget's own block, in place: no second block appended.
    content = file_layer.read_note("Meetings/Review.md", notes_dir=notes_dir)["content"]
    assert content.startswith("# Review\n\n```listen\n")
    assert content.endswith("\n```\n\nAfter the widget.\n")
    assert content.count("```listen") == 1
    block = json.loads(voice.LISTEN_FENCE.search(content).group(1))
    assert block["id"] == "lw_abc"
    assert block["status"] == "completed"
    assert block["dialogue"] == FAKE_RESULT["dialogue"]


def test_transcribe_upload_for_a_widget_gone_from_its_note_still_returns_the_result(client, session, notes_dir):
    write_note(notes_dir, "Other.md", "No widget here.")

    response = client.post(
        "/api/voice/transcribe",
        data={"note_path": "Other.md", "widget_id": "lw_gone"},
        files={"file": ("recording.webm", b"fake webm", "audio/webm")},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["id"] == "lw_gone"
    assert result["source"] == "mic"
    assert result["note_updated"] is False
    assert file_layer.read_note("Other.md", notes_dir=notes_dir)["content"] == "No widget here."


def test_transcribe_upload_refuses_other_files_and_missing_notes(client, session):
    assert client.post("/api/voice/transcribe", files={"file": ("notes.exe", b"MZ")}).status_code == 400
    missing = client.post("/api/voice/transcribe", data={"note_path": "Nope.md"}, files={"file": ("a.wav", b"RIFF")})
    assert missing.status_code == 404


def test_audio_files_are_served_from_their_folders_only(client):
    recording = voice.recordings_dir() / "voice_20261018_130000.wav"
    voice.save_wav(np.zeros(160, dtype=np.float32), 16000, recording)

    ok = client.get("/api/voice/audio/voice_20261018_130000.wav")
    assert ok.status_code == 200
    assert ok.headers["content-type"] == "audio/wav"
    assert client.get("/api/voice/audio/missing.wav").status_code == 404
    assert client.get("/api/voice/audio/..%5Csecret.wav").status_code == 400
    assert client.get("/api/voice/snippets/voice_20261018_130000.wav").status_code == 404  # not a snippet


# --- Transcription, diarization and voiceprints -------------------------------------------------------------------


def unit(*values: float) -> np.ndarray:
    vector = np.zeros(512, dtype=np.float32)
    vector[: len(values)] = values
    return voice.normalize(vector)


ALICE = unit(1, 0.05)
BOB = unit(0.05, 1)


def test_cluster_speakers_numbers_them_in_speaking_order():
    assert voice.cluster_speakers([]) == []
    assert voice.cluster_speakers([BOB]) == [1]
    assert voice.cluster_speakers([BOB, BOB, ALICE, BOB, ALICE]) == [1, 1, 2, 1, 2]
    # Close embeddings are one speaker.
    assert voice.cluster_speakers([ALICE, unit(1, 0.1), unit(1, 0.0)]) == [1, 1, 1]


def test_identify_speaker_matches_enrolled_voiceprints_over_the_threshold():
    assert voice.identify_speaker(ALICE) is None  # nobody enrolled yet
    voice.save_contact("Alice", email="alice@example.com", embedding=ALICE)

    match = voice.identify_speaker(unit(1, 0.1))
    assert match["name"] == "Alice"
    assert match["email"] == "alice@example.com"
    assert match["similarity"] > voice.MATCH_THRESHOLD
    assert voice.identify_speaker(BOB) is None


def test_save_contact_blends_a_new_sample_into_the_voiceprint():
    voice.save_contact("Alice", embedding=ALICE)
    contact = voice.save_contact("alice", embedding=BOB)  # same person, another case

    assert contact["sample_count"] == 2
    stored = np.load(voice.voiceprints_dir() / "alice.npy")
    assert np.dot(stored, ALICE) > np.dot(stored, BOB)  # 60% old, 40% new
    assert [c["name"] for c in voice.list_contacts()] == ["alice"]
    assert voice.list_contacts()[0]["has_voiceprint"] is True


def fake_audio(monkeypatch, embeddings_by_start: dict[float, np.ndarray]) -> Path:
    """A 30 s recording whose segments (keyed by their start) embed as given."""
    monkeypatch.setattr(voice, "load_audio", lambda path: (np.zeros(30 * 16000, dtype=np.float32), 16000))
    starts = sorted(embeddings_by_start)

    def embed(chunk, sr):
        # Segments are cut in order, so the n-th call is the n-th segment.
        embed.calls += 1
        return embeddings_by_start[starts[embed.calls - 1]]

    embed.calls = 0
    monkeypatch.setattr(voice, "extract_speaker_embedding", embed)
    return voice.recordings_dir() / "voice_20261018_130000.wav"


SEGMENTS = [
    {"start": 0.0, "end": 3.0, "text": "Hello everyone."},
    {"start": 3.5, "end": 6.0, "text": "Let's start."},
    {"start": 7.0, "end": 10.0, "text": "Let's review the frame 12 calculations."},
    {"start": 20.0, "end": 22.0, "text": "Agreed."},
]


def test_diarize_names_known_speakers_and_snips_unknown_ones(monkeypatch):
    voice.save_contact("Alice", email="alice@example.com", embedding=ALICE)
    path = fake_audio(monkeypatch, {0.0: ALICE, 3.5: ALICE, 7.0: BOB, 20.0: ALICE})

    speakers, participants = voice.diarize_segments(SEGMENTS, path)

    assert speakers == ["Alice", "Alice", "Participant 2", "Alice"]
    alice, unknown = participants
    assert alice["is_tagged"] is True and alice["display_name"] == "Alice" and alice["snippet_url"] is None
    assert unknown["is_tagged"] is False
    assert unknown["sample_text"] == "Let's review the frame 12 calculations."
    assert unknown["snippet_url"] == "/api/voice/snippets/voice_20261018_130000_participant_2.wav"
    with wave.open(str(voice.snippets_dir() / "voice_20261018_130000_participant_2.wav")) as snippet:
        assert snippet.getnframes() == 3 * 16000
    # Each speaker's embedding is kept for tagging them later.
    assert (voice.embeddings_dir() / "voice_20261018_130000_2.npy").exists()


def test_diarize_without_readable_audio_is_one_speaker(monkeypatch):
    def unreadable(path):
        raise OSError("bad file")

    monkeypatch.setattr(voice, "load_audio", unreadable)
    speakers, participants = voice.diarize_segments(SEGMENTS, Path("x.wav"))
    assert speakers == ["Participant 1"] * 4
    assert len(participants) == 1 and participants[0]["is_tagged"] is False


def test_build_dialogue_groups_turns_and_splits_on_long_pauses():
    dialogue = voice.build_dialogue(SEGMENTS, ["Alice", "Alice", "Participant 2", "Participant 2"])
    assert dialogue.split("\n\n") == [
        "[00:00 - 00:06] **Alice:** Hello everyone. Let's start.",
        "[00:07 - 00:10] **Participant 2:** Let's review the frame 12 calculations.",
        "[00:20 - 00:22] **Participant 2:** Agreed.",
    ]


def test_transcribe_audio_pipeline(monkeypatch):
    path = voice.recordings_dir() / "voice_20261018_130000.wav"
    voice.save_wav(np.zeros(16000, dtype=np.float32), 16000, path)
    seen = {}

    class FakeModel:
        def transcribe(self, audio, **kwargs):
            seen.update(kwargs)
            segments = [SimpleNamespace(start=s["start"], end=s["end"], text=f" {s['text']} ") for s in SEGMENTS[:3]]
            return iter(segments), SimpleNamespace(duration=10.0)

    monkeypatch.setattr(voice, "get_whisper_model", lambda name=None: FakeModel())
    monkeypatch.setattr(
        voice,
        "diarize_segments",
        lambda segments, p: (["Participant 1", "Participant 1", "Participant 2"], [{"speaker_id": "Participant 1"}, {"speaker_id": "Participant 2"}]),
    )
    stages = []

    result = voice.transcribe_audio(path, progress=stages.append)

    assert seen["vad_filter"] is True
    assert seen["vad_parameters"] == {"min_silence_duration_ms": 500}
    assert seen["language"] == "en"
    assert result["duration"] == 10.0
    assert result["full_text"] == "Hello everyone. Let's start. Let's review the frame 12 calculations."
    assert result["dialogue"].startswith("[00:00 - 00:06] **Participant 1:** Hello everyone. Let's start.")
    assert result["audio_url"] == "/api/voice/audio/voice_20261018_130000.wav"
    assert "Diarizing speakers..." in stages
    assert path.with_suffix(".txt").read_text(encoding="utf-8").startswith("Recording: voice_20261018_130000.wav")


def test_compute_fbank_shape():
    feats = voice.compute_fbank(np.random.default_rng(0).standard_normal(16000) * 0.1)
    assert feats.shape == (98, 80)  # 1 s: (16000 - 400) // 160 + 1 frames
    assert feats.dtype == np.float32
    assert np.allclose(feats.mean(axis=0), 0, atol=1e-4)  # mean-normalised


def test_resample_and_downmix_and_mix():
    stereo = np.array([1000, 3000] * 4410, dtype=np.int16).tobytes()  # 0.1 s at 44.1 kHz
    mono = voice.resample_and_downmix(stereo, 44100, 2)
    assert len(mono) == 1600 and np.all(mono == 2000)
    mixed = voice.mix(np.full(4, 30000, dtype=np.int16), np.full(2, 30000, dtype=np.int16))
    assert list(mixed) == [32767, 32767, 27000, 27000]


# --- Tagging participants -----------------------------------------------------------------------------------------


def test_tag_participant_renames_their_turns():
    block = {"id": "lw_abc", **FAKE_RESULT}
    tagged = voice.tag_participant(block, "Participant 2", "Bob", "bob@example.com")

    assert "**Bob:** Let's review" in tagged["dialogue"]
    assert "Participant 2" not in tagged["dialogue"]
    assert tagged["participants"][1] == {**FAKE_RESULT["participants"][1], "display_name": "Bob", "is_tagged": True, "email": "bob@example.com"}
    assert block["participants"][1]["display_name"] == "Participant 2"  # not changed in place
    assert voice.has_untagged(block) and not voice.has_untagged(tagged)


def test_tag_participant_endpoint_enrolls_and_updates_the_note(client, notes_dir):
    np.save(voice.embeddings_dir() / "voice_20261018_130000_2.npy", BOB)
    block = {"id": "lw_abc", "status": "completed", **FAKE_RESULT}
    write_note(notes_dir, "Review.md", f"Before.\n\n{voice.listen_block_markdown(block)}\n")

    response = client.post(
        "/api/voice/tag-participant",
        json={
            "speaker_id": "Participant 2",
            "alias": " Bob ",
            "audio_stem": "voice_20261018_130000",
            "cluster_id": 2,
            "block": block,
            "widget_id": "lw_abc",
            "note_path": "Review.md",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["note_updated"] is True
    assert body["has_untagged"] is False
    assert "**Bob:**" in body["block"]["dialogue"]
    assert body["contact"]["name"] == "Bob" and body["contact"]["sample_count"] == 1
    saved = json.loads(voice.LISTEN_FENCE.search(file_layer.read_note("Review.md", notes_dir=notes_dir)["content"]).group(1))
    assert saved["participants"][1]["display_name"] == "Bob"
    # Bob is recognised from now on.
    assert voice.identify_speaker(BOB)["name"] == "Bob"
    assert client.get("/api/voice/contacts").json()[0]["has_voiceprint"] is True


def test_tag_participant_without_a_note_returns_the_tagged_block(client):
    response = client.post(
        "/api/voice/tag-participant",
        json={"speaker_id": "Participant 2", "alias": "Bob", "block": {"id": "lw_abc", **FAKE_RESULT}},
    )
    assert response.status_code == 200
    assert response.json()["note_updated"] is False
    assert response.json()["block"]["participants"][1]["display_name"] == "Bob"
    assert response.json()["contact"]["sample_count"] == 0  # no embedding kept: named, but no voiceprint


def test_tag_participant_as_a_person_added_to_people(client):
    """The widget's picker adds a typed name to People, then tags the speaker with that person's name and email."""
    person = client.post("/api/people", json={"space_id": 1, "name": " Sarah Connor ", "is_external": False}).json()
    assert person["name"] == "Sarah Connor" and person["email"] is None

    response = client.post(
        "/api/voice/tag-participant",
        json={
            "speaker_id": "Participant 2",
            "alias": person["name"],
            "email": person["email"],
            "block": {"id": "lw_abc", **FAKE_RESULT},
        },
    )

    assert response.status_code == 200
    tagged = response.json()["block"]["participants"][1]
    assert tagged["display_name"] == "Sarah Connor" and tagged["is_tagged"] is True
    assert "**Sarah Connor:** Let's review" in response.json()["block"]["dialogue"]
    assert [p["name"] for p in client.get("/api/people?space_id=1").json()] == ["Sarah Connor"]


def test_retag_participant_renames_them_as_someone_else():
    block = {"id": "lw_abc", **FAKE_RESULT}
    retagged = voice.tag_participant(block, "Participant 1", "Carol")

    assert "**Carol:** Hello." in retagged["dialogue"]
    assert "Alice" not in retagged["dialogue"]
    assert retagged["participants"][0]["display_name"] == "Carol" and retagged["participants"][0]["is_tagged"] is True
    assert retagged["participants"][0]["email"] == ""  # Alice's email isn't Carol's
    assert retagged["participants"][1] == FAKE_RESULT["participants"][1]
    # Tagging with the same name again keeps the email.
    assert voice.tag_participant(block, "Participant 1", "Alice")["participants"][0]["email"] == "alice@example.com"


def test_untag_participant_sets_them_back_to_unidentified():
    block = {"id": "lw_abc", **FAKE_RESULT}
    untagged = voice.untag_participant(block, "Participant 1")

    assert "**Participant 1:** Hello." in untagged["dialogue"]
    assert "Alice" not in untagged["dialogue"]
    assert untagged["participants"][0] == {**FAKE_RESULT["participants"][0], "display_name": "Participant 1", "is_tagged": False, "email": ""}
    assert block["participants"][0]["display_name"] == "Alice"  # not changed in place
    assert voice.untag_participant(block, "Participant 9") is block


def test_untag_participant_endpoint_updates_the_note(client, notes_dir):
    block = {"id": "lw_abc", "status": "completed", **FAKE_RESULT}
    write_note(notes_dir, "Review.md", f"Before.\n\n{voice.listen_block_markdown(block)}\n")

    response = client.post(
        "/api/voice/untag-participant",
        json={"speaker_id": "Participant 1", "block": block, "widget_id": "lw_abc", "note_path": "Review.md"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["note_updated"] is True and body["has_untagged"] is True and body["contact"] == {}
    assert "**Participant 1:** Hello." in body["block"]["dialogue"]
    saved = json.loads(voice.LISTEN_FENCE.search(file_layer.read_note("Review.md", notes_dir=notes_dir)["content"]).group(1))
    assert saved["participants"][0]["display_name"] == "Participant 1" and saved["participants"][0]["is_tagged"] is False
    assert "**Participant 1:** Hello." in saved["dialogue"]


def test_untag_participant_without_a_note_returns_the_untagged_block(client):
    response = client.post(
        "/api/voice/untag-participant", json={"speaker_id": "Participant 1", "block": {"id": "lw_abc", **FAKE_RESULT}}
    )
    assert response.status_code == 200
    assert response.json()["note_updated"] is False
    assert response.json()["block"]["participants"][0]["is_tagged"] is False


TWO_UNKNOWN = {
    "id": "lw_abc",
    "participants": [
        {"speaker_id": "Participant 1", "display_name": "Participant 1", "is_tagged": False, "email": "", "cluster_id": 1,
         "audio_stem": "x", "snippet_url": "/api/voice/snippets/x_participant_1.wav", "sample_text": "Hello."},
        {"speaker_id": "Participant 2", "display_name": "Participant 2", "is_tagged": False, "email": "", "cluster_id": 2,
         "audio_stem": "x", "snippet_url": "/api/voice/snippets/x_participant_2.wav", "sample_text": "Frame 12."},
        {"speaker_id": "Participant 3", "display_name": "Participant 3", "is_tagged": False, "email": "", "cluster_id": 3,
         "audio_stem": "x", "snippet_url": None, "sample_text": "Agreed."},
    ],
    "dialogue": "[00:00 - 00:05] **Participant 1:** Hello.\n\n[00:06 - 00:10] **Participant 3:** Agreed.\n\n"
    "[00:11 - 00:20] **Participant 2:** Frame 12.",
}


def test_tag_participant_merges_duplicate_speakers():
    """The diarization split Alice's voice in two: tagging both as Alice leaves one Alice, with both clips."""
    block = voice.tag_participant(TWO_UNKNOWN, "Participant 1", "Alice", "alice@example.com")
    merged = voice.tag_participant(block, "Participant 2", "alice")

    assert [p["display_name"] for p in merged["participants"]] == ["alice", "Participant 3"]
    alice = merged["participants"][0]
    assert alice["speaker_id"] == "Participant 1" and alice["is_tagged"] is True
    assert alice["email"] == "alice@example.com"  # kept: she's the same person
    assert [(c["speaker_id"], c["cluster_id"], c["snippet_url"], c["sample_text"]) for c in alice["snippets"]] == [
        ("Participant 1", 1, "/api/voice/snippets/x_participant_1.wav", "Hello."),
        ("Participant 2", 2, "/api/voice/snippets/x_participant_2.wav", "Frame 12."),
    ]
    assert merged["dialogue"].count("**alice:**") == 2
    assert "Alice:" not in merged["dialogue"] and "Participant 1" not in merged["dialogue"]
    assert "Participant 2" not in merged["dialogue"] and "**Participant 3:** Agreed." in merged["dialogue"]
    assert len(TWO_UNKNOWN["participants"]) == 3  # not changed in place


def test_merged_participant_is_renamed_and_merged_again_as_one():
    block = voice.tag_participant(TWO_UNKNOWN, "Participant 1", "Alice")
    block = voice.tag_participant(block, "Participant 2", "Alice")

    renamed = voice.tag_participant(block, "Participant 1", "Alice Smith", "alice@example.com")
    assert [p["display_name"] for p in renamed["participants"]] == ["Alice Smith", "Participant 3"]
    assert renamed["dialogue"].count("**Alice Smith:**") == 2 and "**Alice:**" not in renamed["dialogue"]
    assert len(renamed["participants"][0]["snippets"]) == 2

    # A third voice of hers, merged in from the other side: still one Alice Smith, first in the list.
    again = voice.tag_participant(renamed, "Participant 3", "Alice Smith")
    assert [p["display_name"] for p in again["participants"]] == ["Alice Smith"]
    assert [c["speaker_id"] for c in again["participants"][0]["snippets"]] == ["Participant 1", "Participant 2", "Participant 3"]
    assert again["participants"][0]["email"] == "alice@example.com"
    assert again["dialogue"].count("**Alice Smith:**") == 3


def test_retag_merges_duplicates_left_by_older_tagging():
    """Blocks tagged before merging existed can hold two entries of one name: re-tagging either merges them."""
    block = {
        **TWO_UNKNOWN,
        "participants": [
            {**p, "display_name": "Alice", "is_tagged": True} if p["cluster_id"] < 3 else p for p in TWO_UNKNOWN["participants"]
        ],
        "dialogue": TWO_UNKNOWN["dialogue"].replace("Participant 1", "Alice").replace("Participant 2", "Alice"),
    }
    renamed = voice.tag_participant(block, "Participant 2", "Carol")
    assert [p["display_name"] for p in renamed["participants"]] == ["Carol", "Participant 3"]
    assert renamed["dialogue"].count("**Carol:**") == 2


def test_untag_merged_participant_keeps_them_one_speaker_with_their_clips():
    block = voice.tag_participant(TWO_UNKNOWN, "Participant 1", "Alice", "alice@example.com")
    block = voice.tag_participant(block, "Participant 2", "Alice")

    untagged = voice.untag_participant(block, "Participant 1")

    assert [p["display_name"] for p in untagged["participants"]] == ["Participant 1", "Participant 3"]
    speaker = untagged["participants"][0]
    assert speaker["is_tagged"] is False and speaker["email"] == "" and len(speaker["snippets"]) == 2
    assert untagged["dialogue"].count("**Participant 1:**") == 2 and "Alice" not in untagged["dialogue"]
    assert voice.has_untagged(untagged)


def test_tag_participant_endpoint_merges_into_the_note(client, notes_dir):
    block = voice.tag_participant({**TWO_UNKNOWN, "status": "completed"}, "Participant 1", "Alice")
    write_note(notes_dir, "Review.md", f"{voice.listen_block_markdown(block)}\n")

    response = client.post(
        "/api/voice/tag-participant",
        json={"speaker_id": "Participant 2", "alias": "Alice", "block": block, "widget_id": "lw_abc", "note_path": "Review.md"},
    )

    assert response.status_code == 200
    saved = json.loads(voice.LISTEN_FENCE.search(file_layer.read_note("Review.md", notes_dir=notes_dir)["content"]).group(1))
    for result in (response.json()["block"], saved):
        assert [p["display_name"] for p in result["participants"]] == ["Alice", "Participant 3"]
        assert len(result["participants"][0]["snippets"]) == 2


# --- The listen block ---------------------------------------------------------------------------------------------


def test_listen_block_round_trip():
    data = {"id": "lw_abc", "dialogue": "Line one\n\nSay `this` ```", "participants": []}
    content = f"Intro\n\n{voice.listen_block_markdown(data)}\n\n{IDLE_BLOCK.replace('lw_abc', 'lw_other')}\n"

    updated = voice.update_listen_block(content, "lw_abc", lambda old: {**old, "status": "completed"})

    blocks = [json.loads(m.group(1)) for m in voice.LISTEN_FENCE.finditer(updated)]
    assert blocks[0] == {**data, "status": "completed"}
    assert blocks[1]["id"] == "lw_other"
    assert voice.update_listen_block(content, "lw_missing", lambda old: old) is None


# --- Meeting titles (phase-25) -------------------------------------------------------------------------------------


@pytest.mark.parametrize("transcript", ["", "   ", "Hi there", "Yes ok right", "Okay sure.\n"])
def test_meeting_title_needs_a_real_transcript(transcript, monkeypatch):
    import shutil

    monkeypatch.setattr(shutil, "which", lambda name: "claude")
    assert voice.generate_meeting_title(transcript, SimpleNamespace(gemini_api_key=None)) is None


@pytest.mark.parametrize(
    ("reply", "title"),
    [
        ('"Hull Framing Review."', "Hull Framing Review"),
        ("# Title: **Stability Review**\nSecond line", "Stability Review"),
        ("\n\n  `Weekly   sync`;  \n", "Weekly sync"),
        ("- 'Budget planning':", "Budget planning"),
        ("\u201cKeel Design\u201d", "Keel Design"),
        ("ok", None),
        ("", None),
        (None, None),
    ],
)
def test_clean_meeting_title(reply, title):
    assert voice.clean_meeting_title(reply) == title


def test_clean_meeting_title_caps_its_length():
    assert len(voice.clean_meeting_title("word " * 40)) <= 80


TRANSCRIPT = "We reviewed the hull framing and the stability calculations for the new yacht."


class FakeSecret:
    def get_secret_value(self):
        return "secret-key"


def gemini_settings():
    return SimpleNamespace(gemini_api_key=FakeSecret())


def test_meeting_title_from_the_gemini_api(monkeypatch):
    import litellm

    import model_catalog

    calls = []

    def completion(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content='"Hull Framing Review."\n'))])

    monkeypatch.setattr(litellm, "completion", completion)
    monkeypatch.setattr(
        model_catalog,
        "active_gemini_api_models",
        lambda defaults, settings=None: {"pro": "gemini/gemini-pro", "fast": "gemini/gemini-4-hydrogen"},
    )

    assert voice.generate_meeting_title(TRANSCRIPT * 100, gemini_settings()) == "Hull Framing Review"
    (call,) = calls
    assert call["model"] == "gemini/gemini-4-hydrogen"
    assert call["api_key"] == "secret-key"
    assert (call["max_tokens"], call["temperature"], call["timeout"]) == (40, 0.2, 15)
    prompt = call["messages"][0]["content"]
    assert "3 to 7 words" in prompt
    assert len(prompt) < 4000 + 400  # only the first 4,000 characters of the transcript


def test_meeting_title_falls_back_to_the_claude_cli(monkeypatch):
    import shutil
    import subprocess

    runs = []

    def run(args, **kwargs):
        runs.append((args, kwargs))
        return SimpleNamespace(returncode=0, stdout="Stability Review\n", stderr="")

    monkeypatch.setattr(shutil, "which", lambda name: "C:/bin/claude.cmd" if name == "claude" else None)
    monkeypatch.setattr(subprocess, "run", run)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "should-not-leak")

    assert voice.generate_meeting_title(TRANSCRIPT, SimpleNamespace(gemini_api_key=None)) == "Stability Review"
    ((args, kwargs),) = runs
    assert args == [
        "C:/bin/claude.cmd", "-p", "--model", "haiku", "--output-format", "text", "--no-session-persistence", "--tools", ""
    ]
    assert TRANSCRIPT in kwargs["input"]  # the prompt goes on stdin, not the command line
    assert not any(TRANSCRIPT in arg for arg in args)
    assert kwargs["timeout"] == 20
    assert "ANTHROPIC_API_KEY" not in kwargs["env"]


def test_meeting_title_without_any_model_is_none(monkeypatch):
    import shutil

    monkeypatch.setattr(shutil, "which", lambda name: None)
    assert voice.generate_meeting_title(TRANSCRIPT, SimpleNamespace(gemini_api_key=None)) is None


def test_meeting_title_failures_are_none(monkeypatch, caplog):
    import shutil
    import subprocess

    import litellm

    def boom(**kwargs):
        raise RuntimeError("provider down secret-key")

    monkeypatch.setattr(litellm, "completion", boom)
    assert voice.generate_meeting_title(TRANSCRIPT, gemini_settings()) is None
    assert "secret-key" not in caplog.text

    def timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired(args[0], 20)

    monkeypatch.setattr(shutil, "which", lambda name: "claude")
    monkeypatch.setattr(subprocess, "run", timeout)
    assert voice.generate_meeting_title(TRANSCRIPT, SimpleNamespace(gemini_api_key=None)) is None

    monkeypatch.setattr(subprocess, "run", lambda *a, **k: SimpleNamespace(returncode=1, stdout="Some Title", stderr="x"))
    assert voice.generate_meeting_title(TRANSCRIPT, SimpleNamespace(gemini_api_key=None)) is None


def meeting(client, notes_dir, path="Meetings/Quick meeting.md", **data):
    write_note(notes_dir, path, f"{IDLE_BLOCK}\n\nTyped during the meeting.\n")
    return client.post(
        "/api/voice/transcribe",
        data={"note_path": path, "widget_id": "lw_abc", **data},
        files={"file": ("recording.webm", b"fake webm", "audio/webm")},
    )


@pytest.fixture
def titled(monkeypatch):
    import datetime

    seen = []

    def generate(transcript, settings=None):
        seen.append(transcript)
        return "Frame 12 Review"

    monkeypatch.setattr(voice, "generate_meeting_title", generate)
    monkeypatch.setattr(main, "_today", lambda: datetime.date(2026, 12, 29))
    return seen


def test_transcribe_auto_title_renames_the_meeting_note(client, session, notes_dir, titled):
    import database
    from models import HistoryRecord
    from sqlalchemy import select

    write_note(notes_dir, "Meetings/Quick meeting.md", f"{IDLE_BLOCK}\n\nTyped during the meeting.\n")
    task_id = client.post(
        "/api/tasks", json={"space_id": 1, "title": "Follow up", "note_path": "Meetings/Quick meeting.md"}
    ).json()["id"]
    chat = {
        "id": "t-1", "title": "t", "createdAt": 1, "updatedAt": 1, "entries": [],
        "linkedNotes": ["Meetings/Quick meeting.md"],
    }
    assert client.put("/api/chat/history", json={"space_id": 1, "threads": [chat], "active_id": None}).status_code == 200

    response = client.post(
        "/api/voice/transcribe",
        data={"note_path": "Meetings/Quick meeting.md", "widget_id": "lw_abc", "auto_title": "true"},
        files={"file": ("recording.webm", b"fake webm", "audio/webm")},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["note_path"] == "Meetings/Frame 12 Review.md"
    assert result["note_title"] == "Frame 12 Review"
    assert result["note_updated"] is True
    assert titled == [FAKE_RESULT["dialogue"]]
    assert not (notes_dir / "Meetings" / "Quick meeting.md").exists()
    note = file_layer.read_note("Meetings/Frame 12 Review.md", notes_dir=notes_dir)
    assert note["frontmatter"]["title"] == "Frame 12 Review"
    assert "Typed during the meeting." in note["content"]
    assert json.loads(voice.LISTEN_FENCE.search(note["content"]).group(1))["status"] == "completed"
    assert client.get(f"/api/tasks/{task_id}").json()["note_path"] == "Meetings/Frame 12 Review.md"
    threads = client.get("/api/chat/history?space_id=1").json()["threads"]
    assert threads[0]["linkedNotes"] == ["Meetings/Frame 12 Review.md"]
    with database.SessionLocal() as db:
        records = list(
            db.scalars(
                select(HistoryRecord)
                .where(HistoryRecord.entity_id == "Meetings/Frame 12 Review.md")
                .order_by(HistoryRecord.id)
            )
        )
    assert [(r.action, r.source) for r in records] == [("rename", "voice"), ("update", "voice")]
    assert records[-1].snapshot["frontmatter"]["title"] == "Frame 12 Review"


def test_transcribe_auto_title_avoids_taken_names(client, session, notes_dir, titled):
    write_note(notes_dir, "Meetings/Frame 12 Review.md", "Earlier meeting")
    write_note(notes_dir, "Meetings/Frame 12 Review (2026-12-29).md", "Earlier today")

    first = meeting(client, notes_dir, "Meetings/A.md", auto_title="true").json()
    second = meeting(client, notes_dir, "Meetings/B.md", auto_title="true").json()

    assert first["note_path"] == "Meetings/Frame 12 Review (2026-12-29 2).md"
    assert second["note_path"] == "Meetings/Frame 12 Review (2026-12-29 3).md"
    assert file_layer.read_note("Meetings/Frame 12 Review.md", notes_dir=notes_dir)["content"] == "Earlier meeting"


def test_transcribe_auto_title_keeps_a_note_already_so_named(client, session, notes_dir, titled):
    result = meeting(client, notes_dir, "frame 12 review.md", auto_title="true").json()

    assert result["note_path"] == "frame 12 review.md"
    assert result["note_title"] == "Frame 12 Review"
    assert file_layer.read_note("frame 12 review.md", notes_dir=notes_dir)["frontmatter"]["title"] == "Frame 12 Review"


def test_transcribe_auto_title_without_a_title_keeps_the_note(client, session, notes_dir, monkeypatch):
    monkeypatch.setattr(voice, "generate_meeting_title", lambda transcript, settings=None: None)

    result = meeting(client, notes_dir, auto_title="true").json()

    assert (result["note_path"], result["note_title"]) == ("Meetings/Quick meeting.md", None)
    note = file_layer.read_note("Meetings/Quick meeting.md", notes_dir=notes_dir)
    assert note["frontmatter"]["title"] == "Meeting"  # as write_note left it


def test_transcribe_auto_title_skips_short_transcripts(client, session, notes_dir, titled, monkeypatch):
    def short(path, progress=None):
        return {**FAKE_RESULT, "full_text": "Hi.", "audio_file": path.name, "audio_url": voice.audio_url(path.name)}

    monkeypatch.setattr(voice, "transcribe_audio", short)

    result = meeting(client, notes_dir, auto_title="true").json()

    assert titled == []
    assert result["note_path"] == "Meetings/Quick meeting.md"


def test_transcribe_without_auto_title_leaves_the_note_alone(client, session, notes_dir, titled):
    result = meeting(client, notes_dir).json()
    explicit = meeting(client, notes_dir, "Meetings/Other.md", auto_title="false").json()

    assert titled == []
    assert (result["note_path"], result["note_title"]) == ("Meetings/Quick meeting.md", None)
    assert explicit["note_path"] == "Meetings/Other.md"
    assert file_layer.read_note("Meetings/Quick meeting.md", notes_dir=notes_dir)["frontmatter"]["title"] == "Meeting"


def test_transcribe_auto_title_ignored_when_the_widget_is_gone(client, session, notes_dir, titled):
    write_note(notes_dir, "Other.md", "No widget here.")

    result = client.post(
        "/api/voice/transcribe",
        data={"note_path": "Other.md", "widget_id": "lw_gone", "auto_title": "true"},
        files={"file": ("recording.webm", b"fake webm", "audio/webm")},
    ).json()

    assert titled == []
    assert (result["note_path"], result["note_updated"]) == ("Other.md", False)


# --- Seekable browser recordings & fallback meeting titles (phase 25, feedback round 3) ---------------------------


def live_webm(path: Path, seconds: float = 2.0) -> Path:
    """A WebM/Opus file written as a browser's MediaRecorder writes it: no Duration, no Cues."""
    import av

    with av.open(str(path), "w", format="webm", options={"live": "1"}) as out:
        stream = out.add_stream("libopus", rate=48000)
        stream.layout = "mono"
        for i in range(int(seconds * 50)):
            frame = av.AudioFrame.from_ndarray(np.zeros((1, 960), dtype=np.int16), format="s16", layout="mono")
            frame.sample_rate = 48000
            frame.pts = i * 960
            for packet in stream.encode(frame):
                out.mux(packet)
        for packet in stream.encode(None):
            out.mux(packet)
    return path


def webm_duration(path: Path):
    import av

    with av.open(str(path)) as container:
        return container.duration


def test_ensure_seekable_audio_gives_a_browser_webm_its_duration(tmp_path):
    tmp_path = tmp_path / "recordings"
    tmp_path.mkdir()
    path = live_webm(tmp_path / "voice_1.webm")
    assert webm_duration(path) is None

    assert voice.ensure_seekable_audio(path) is True

    assert webm_duration(path) / 1_000_000 == pytest.approx(2.0, abs=0.1)
    assert sorted(p.name for p in tmp_path.iterdir()) == ["voice_1.webm"]  # no temp file left behind
    assert voice.ensure_seekable_audio(path) is False  # already seekable: left alone


def test_ensure_seekable_audio_never_raises(tmp_path):
    tmp_path = tmp_path / "recordings"
    tmp_path.mkdir()
    stub = tmp_path / "stub.webm"
    stub.write_bytes(b"fake webm")
    wav = tmp_path / "a.wav"
    voice.save_wav(np.zeros(160, dtype=np.float32), 16000, wav)

    assert voice.ensure_seekable_audio(stub) is False
    assert stub.read_bytes() == b"fake webm"
    assert voice.ensure_seekable_audio(wav) is False
    assert voice.ensure_seekable_audio(tmp_path / "missing.webm") is False
    assert sorted(p.name for p in tmp_path.iterdir()) == ["a.wav", "stub.webm"]


def test_audio_endpoint_makes_old_webm_recordings_seekable(client):
    path = live_webm(voice.recordings_dir() / "voice_20261229_174706.webm")

    response = client.get("/api/voice/audio/voice_20261229_174706.webm", headers={"Range": "bytes=0-99"})

    assert response.status_code == 206
    assert response.headers["accept-ranges"] == "bytes"
    assert response.headers["content-type"] == "audio/webm"
    assert len(response.content) == 100
    assert webm_duration(path) / 1_000_000 == pytest.approx(2.0, abs=0.1)
    assert client.get("/api/voice/audio/missing.webm").status_code == 404
    assert client.get("/api/voice/audio/..%5Csecret.webm").status_code == 400


def test_transcribe_upload_makes_the_webm_seekable(client, notes_dir, monkeypatch):
    import io

    source = live_webm(voice.recordings_dir() / "source.webm")
    body = source.read_bytes()
    source.unlink()
    seen = {}

    def fake_transcribe(path, progress=None):
        seen["duration"] = webm_duration(path)
        return {**FAKE_RESULT, "audio_file": path.name, "audio_url": voice.audio_url(path.name)}

    monkeypatch.setattr(voice, "transcribe_audio", fake_transcribe)

    response = client.post("/api/voice/transcribe", files={"file": ("recording.webm", io.BytesIO(body), "audio/webm")})

    assert response.status_code == 200
    assert seen["duration"] / 1_000_000 == pytest.approx(2.0, abs=0.1)


def test_fallback_meeting_title():
    import datetime

    assert voice.fallback_meeting_title("2026-12-29T17:47:06") == "Untitled Meeting on 29 December 2026, 17:47"
    assert voice.fallback_meeting_title(datetime.datetime(2027, 3, 5, 9, 4)) == "Untitled Meeting on 5 March 2027, 09:04"
    assert voice.fallback_meeting_title(None).startswith("Untitled Meeting on ")
    assert voice.fallback_meeting_title("not a date").startswith("Untitled Meeting on ")


def untitled_meeting(client, notes_dir, path="Meetings/Untitled.md"):
    file_layer.write_note(path, f"{IDLE_BLOCK}\n", {"state": "draft"}, "write_directly", notes_dir=notes_dir)
    return client.post(
        "/api/voice/transcribe",
        data={"note_path": path, "widget_id": "lw_abc", "auto_title": "true"},
        files={"file": ("recording.webm", b"fake webm", "audio/webm")},
    )


def test_transcribe_auto_title_falls_back_to_an_untitled_meeting_title(client, session, notes_dir, monkeypatch):
    import datetime

    monkeypatch.setattr(voice, "generate_meeting_title", lambda transcript, settings=None: None)
    monkeypatch.setattr(main, "_today", lambda: datetime.date(2026, 12, 29))

    result = untitled_meeting(client, notes_dir).json()

    title = voice.fallback_meeting_title(result["recorded_at"])
    assert title.startswith("Untitled Meeting on ")
    assert result["note_title"] == title
    assert result["note_path"] == f"Meetings/{main.sanitize_note_filename(title)}.md"
    assert not (notes_dir / "Meetings" / "Untitled.md").exists()
    note = file_layer.read_note(result["note_path"], notes_dir=notes_dir)
    assert note["frontmatter"]["title"] == title
    import spaces

    assert spaces.note_summary(result["note_path"], notes_dir).title == title


def test_transcribe_auto_title_short_transcript_falls_back_too(client, session, notes_dir, titled, monkeypatch):
    def short(path, progress=None):
        return {**FAKE_RESULT, "full_text": "Hi.", "audio_file": path.name, "audio_url": voice.audio_url(path.name)}

    monkeypatch.setattr(voice, "transcribe_audio", short)

    result = untitled_meeting(client, notes_dir).json()

    assert titled == []  # too short to ask a model
    assert result["note_title"].startswith("Untitled Meeting on ")
    assert result["note_path"].startswith("Meetings/Untitled Meeting on ")


# --- Suggested note titles (phase 25, feedback round 4) -----------------------------------------------------------


def listen_block(**data):
    return voice.listen_block_markdown({"id": "lw_abc", "status": "done", "source": "mic", **data})


WIDGET_JSON = (
    '```whiteboard\n{"elements":[{"type":"rect","label":"WHITEBOARDSECRET"}]}\n```\n\n'
    '```spreadsheet\n{"sheet":"SPREADSHEETSECRET"}\n```\n\n'
    '```pdf\n{"file":"PDFSECRET.pdf"}\n```\n\n'
    '~~~illustration\n{"svg":"ILLUSTRATIONSECRET"}\n~~~\n'
)


def test_extract_title_source_keeps_prose():
    content = "# Shelf plan\n\n- Measure   the rack\n-  Order brackets\n\n\nSome  closing words.\n"
    assert voice.extract_title_source(content) == "# Shelf plan\n- Measure the rack\n- Order brackets\nSome closing words."


def test_extract_title_source_adds_the_recording_transcript():
    content = f"{listen_block(dialogue=FAKE_RESULT['dialogue'])}\n\nTyped during the meeting.\n"
    source = voice.extract_title_source(content)
    assert source.startswith("Typed during the meeting.")  # typed notes first, then the transcript
    assert "Alice: Hello." in source and "Let's review `frame 12`." in source
    assert "[00:00" not in source and "**" not in source and '"status"' not in source

    content = f"Notes.\n\n{listen_block(full_text='We discussed the keel design at length.')}\n"
    assert voice.extract_title_source(content) == "Notes.\nWe discussed the keel design at length."


def test_extract_title_source_skips_opaque_widgets():
    source = voice.extract_title_source(f"Rack layout\n\n{WIDGET_JSON}\nAfter the widgets.\n```python\nprint('x')\n```\n")
    assert source == "Rack layout\nAfter the widgets.\nprint('x')"
    assert "SECRET" not in source


def test_extract_title_source_idle_recording_says_nothing():
    assert voice.extract_title_source(IDLE_BLOCK) == ""
    assert voice.extract_title_source(f"{IDLE_BLOCK}\n\n{WIDGET_JSON}") == ""
    assert voice.extract_title_source("```listen\nnot json\n```") == ""
    assert voice.extract_title_source("") == ""


@pytest.mark.parametrize("content", ["", "Hi there", IDLE_BLOCK, WIDGET_JSON, f"{IDLE_BLOCK}\nOk."])
def test_note_title_needs_enough_content(content, monkeypatch):
    import shutil
    import subprocess

    monkeypatch.setattr(shutil, "which", lambda name: "claude")
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: pytest.fail("no model call for a short note"))
    assert voice.generate_note_title(content, SimpleNamespace(gemini_api_key=None)) is None


def test_note_title_from_the_gemini_api(monkeypatch):
    import litellm

    import model_catalog

    calls = []

    def completion(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="**Shelf and rack dimensions.**"))])

    monkeypatch.setattr(litellm, "completion", completion)
    monkeypatch.setattr(
        model_catalog, "active_gemini_api_models", lambda defaults, settings=None: {"fast": "gemini/gemini-4-flash"}
    )

    content = f"Measure the shelf and the rack before ordering.\n\n{WIDGET_JSON}" + "More words here. " * 500
    assert voice.generate_note_title(content, gemini_settings()) == "Shelf and rack dimensions"
    (call,) = calls
    assert call["model"] == "gemini/gemini-4-flash"
    prompt = call["messages"][0]["content"]
    assert prompt.startswith("Below is the content of a note")
    assert "Measure the shelf and the rack" in prompt and "SECRET" not in prompt
    assert len(prompt) < 4000 + 400


def test_note_title_falls_back_to_the_claude_cli(monkeypatch):
    import shutil
    import subprocess

    runs = []

    def run(args, **kwargs):
        runs.append((args, kwargs))
        return SimpleNamespace(returncode=0, stdout="'Frame 12 Review'\n", stderr="")

    monkeypatch.setattr(shutil, "which", lambda name: "claude" if name == "claude" else None)
    monkeypatch.setattr(subprocess, "run", run)

    content = f"{listen_block(dialogue=FAKE_RESULT['dialogue'])}\n\nTyped during the meeting.\n"
    assert voice.generate_note_title(content, SimpleNamespace(gemini_api_key=None)) == "Frame 12 Review"
    ((args, kwargs),) = runs
    assert args[:4] == ["claude", "-p", "--model", "haiku"]
    assert "Typed during the meeting." in kwargs["input"] and "review `frame 12`" in kwargs["input"]


def test_note_title_failures_are_none(monkeypatch):
    import shutil
    import subprocess

    import litellm

    monkeypatch.setattr(litellm, "completion", lambda **k: (_ for _ in ()).throw(RuntimeError("down")))
    assert voice.generate_note_title(TRANSCRIPT, gemini_settings()) is None

    monkeypatch.setattr(shutil, "which", lambda name: "claude")
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: SimpleNamespace(returncode=1, stdout="X Y Z", stderr=""))
    assert voice.generate_note_title(TRANSCRIPT, SimpleNamespace(gemini_api_key=None)) is None

    monkeypatch.setattr(shutil, "which", lambda name: None)
    assert voice.generate_note_title(TRANSCRIPT, SimpleNamespace(gemini_api_key=None)) is None


@pytest.fixture
def suggested(monkeypatch):
    """`voice._complete_title` answering "Suggested Title", with the prompts it was asked."""
    prompts = []

    def complete(prompt, settings=None):
        prompts.append(prompt)
        return "Suggested Title"

    monkeypatch.setattr(voice, "_complete_title", complete)
    return prompts


def test_suggest_title_endpoint_for_a_prose_note(client, notes_dir, suggested):
    response = client.post("/api/notes/suggest-title", json={"content": "Measure the shelf and the rack today."})
    assert response.status_code == 200
    assert response.json() == {"title": "Suggested Title"}
    assert "Measure the shelf and the rack today." in suggested[0]
    assert list(notes_dir.rglob("*.md")) == []  # read-only: nothing written


def test_suggest_title_endpoint_for_a_meeting_note(client, suggested):
    content = f"{listen_block(dialogue=FAKE_RESULT['dialogue'])}\n\n{WIDGET_JSON}\nOk.\n"
    response = client.post("/api/notes/suggest-title", json={"content": content})
    assert response.json() == {"title": "Suggested Title"}
    assert "Alice: Hello." in suggested[0] and "SECRET" not in suggested[0]


def test_suggest_title_endpoint_for_too_little_content(client, suggested):
    for content in ["", "Hi there", IDLE_BLOCK]:
        response = client.post("/api/notes/suggest-title", json={"content": content})
        assert response.status_code == 200
        assert response.json() == {"title": None}
    assert suggested == []


def test_suggest_title_endpoint_validates_its_body(client, suggested):
    assert client.post("/api/notes/suggest-title", json={}).status_code == 422
    assert client.post("/api/notes/suggest-title", json={"content": "x" * 200_001}).status_code == 422


# --- Live (progressive) transcription: voice.transcribe_chunk and POST /api/voice/transcribe-chunk ------------------


def wav_bytes(samples: np.ndarray, rate: int, channels: int = 1, width: int = 2) -> bytes:
    """Float samples (-1..1, interleaved when `channels` > 1) as an in-memory PCM WAV of the given sample width."""
    import io

    if width == 2:
        frames = (np.asarray(samples, dtype=np.float32) * 32767.0).clip(-32768, 32767).astype("<i2").tobytes()
    else:
        frames = (np.asarray(samples, dtype=np.float32) * 127.0 + 128.0).clip(0, 255).astype(np.uint8).tobytes()
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(channels)
        out.setsampwidth(width)
        out.setframerate(rate)
        out.writeframes(frames)
    return buffer.getvalue()


def opus_bytes(fmt: str, seconds: float = 1.0) -> bytes:
    """A 440 Hz tone encoded in memory by PyAV as Opus in a WebM or Ogg container, as a browser records it."""
    import io

    import av

    rate = 48000
    tone = (0.3 * np.sin(2 * np.pi * 440 * np.arange(int(rate * seconds)) / rate)).astype(np.float32)
    buffer = io.BytesIO()
    with av.open(buffer, "w", format=fmt) as container:
        stream = container.add_stream("libopus", rate=rate)
        stream.layout = "mono"
        frame = av.AudioFrame.from_ndarray(tone.reshape(1, -1), format="flt", layout="mono")
        frame.sample_rate = rate
        for packet in stream.encode(frame):
            container.mux(packet)
        for packet in stream.encode(None):
            container.mux(packet)
    return buffer.getvalue()


def test_decode_audio_bytes_reads_a_16k_mono_wav_without_resampling():
    tone = 0.5 * np.sin(2 * np.pi * 440 * np.arange(16000) / 16000)
    samples = voice._decode_audio_bytes(wav_bytes(tone, 16000), ".wav")
    assert samples.dtype == np.float32 and samples.ndim == 1
    assert len(samples) == 16000
    assert np.allclose(samples, tone, atol=1e-3)


def test_decode_audio_bytes_downmixes_and_resamples_a_48k_stereo_wav():
    left = np.full(48000, 0.5, dtype=np.float32)
    right = np.full(48000, -0.1, dtype=np.float32)
    interleaved = np.stack([left, right], axis=1).reshape(-1)
    samples = voice._decode_audio_bytes(wav_bytes(interleaved, 48000, channels=2), ".WAV")
    assert samples.dtype == np.float32 and samples.ndim == 1
    assert len(samples) == 16000
    assert np.allclose(samples, 0.2, atol=1e-3)


def test_decode_audio_bytes_reads_an_8_bit_wav():
    samples = voice._decode_audio_bytes(wav_bytes(np.full(8000, 0.5, dtype=np.float32), 8000, width=1), ".wav")
    assert samples.dtype == np.float32
    assert len(samples) == 16000
    assert np.allclose(samples, 0.5, atol=0.02)
    assert samples.min() >= -1.0 and samples.max() <= 1.0


@pytest.mark.parametrize(("fmt", "suffix"), [("webm", ".webm"), ("ogg", ".ogg")])
def test_decode_audio_bytes_reads_browser_audio_with_pyav_in_memory(fmt, suffix):
    samples = voice._decode_audio_bytes(opus_bytes(fmt), suffix)
    assert samples.dtype == np.float32 and samples.ndim == 1
    assert abs(len(samples) - 16000) < 1600  # Opus pads a little
    assert 0.1 < float(np.abs(samples).max()) <= 1.0


@pytest.mark.parametrize("suffix", [".wav", ".webm"])
def test_decode_audio_bytes_refuses_corrupt_audio(suffix):
    with pytest.raises(voice.VoiceError):
        voice._decode_audio_bytes(b"definitely not audio" * 10, suffix)


class FakeLiveModel:
    """A Whisper model that returns the segments it is given, and remembers how it was called."""

    def __init__(self, segments):
        self.segments = segments
        self.calls: list[tuple[object, dict]] = []

    def transcribe(self, audio, **kwargs):
        self.calls.append((audio, kwargs))
        return iter(SimpleNamespace(**s) for s in self.segments), SimpleNamespace(duration=5.0)


def test_transcribe_chunk_shorter_than_the_minimum_does_not_load_whisper(monkeypatch):
    monkeypatch.setattr(voice, "get_whisper_model", lambda name=None: pytest.fail("Whisper isn't needed"))
    raw = wav_bytes(np.zeros(int(16000 * 0.19), dtype=np.float32), 16000)
    assert voice.transcribe_chunk(raw, ".wav", offset_seconds=12.0, previous_text="Hi") == {"segments": [], "text": ""}


def test_transcribe_chunk_is_fast_offset_and_prompted_by_the_tail(monkeypatch):
    model = FakeLiveModel(
        [
            {"start": 0.0, "end": 1.234, "text": " Hello there. "},
            {"start": 1.3, "end": 1.6, "text": "   "},
            {"start": 1.7, "end": 3.456, "text": " Frame 12 is next."},
        ]
    )
    monkeypatch.setattr(voice, "get_whisper_model", lambda name=None: model)
    previous = "start " + "word\n\n  " * 100 + "THE END"

    result = voice.transcribe_chunk(
        wav_bytes(np.zeros(16000 * 2, dtype=np.float32), 16000), ".wav", offset_seconds=60.5, previous_text=previous
    )

    assert result == {
        "segments": [{"start": 60.5, "end": 61.73, "text": "Hello there."}, {"start": 62.2, "end": 63.96, "text": "Frame 12 is next."}],
        "text": "Hello there. Frame 12 is next.",
    }
    assert len(model.calls) == 1
    audio, kwargs = model.calls[0]
    assert isinstance(audio, np.ndarray) and audio.dtype == np.float32 and audio.ndim == 1 and len(audio) == 32000
    assert kwargs["beam_size"] == 1
    assert kwargs["vad_filter"] is True
    assert kwargs["vad_parameters"] == {"min_silence_duration_ms": 350}
    assert kwargs["condition_on_previous_text"] is False
    assert kwargs["no_speech_threshold"] == 0.6
    assert kwargs["log_prob_threshold"] == -1.0
    assert kwargs["language"] == "en"
    prompt = kwargs["initial_prompt"]
    assert len(prompt) == voice.MAX_LIVE_PROMPT_CHARS == 300
    assert prompt.endswith("word word THE END") and "\n" not in prompt and "  " not in prompt


def test_transcribe_chunk_without_previous_text_gives_no_prompt_and_clamps_a_negative_offset(monkeypatch):
    model = FakeLiveModel([{"start": 0.5, "end": 1.0, "text": "Yes."}])
    monkeypatch.setattr(voice, "get_whisper_model", lambda name=None: model)
    result = voice.transcribe_chunk(wav_bytes(np.zeros(16000, dtype=np.float32), 16000), offset_seconds=-3.0, previous_text="  \n ")
    assert result["segments"] == [{"start": 0.5, "end": 1.0, "text": "Yes."}]
    assert model.calls[0][1]["initial_prompt"] is None


def all_files(root: Path) -> set[Path]:
    return {p for p in root.rglob("*") if p.is_file()} if root.exists() else set()


def test_transcribe_chunk_endpoint_returns_offset_segments_and_writes_nothing(client, notes_dir, monkeypatch):
    model = FakeLiveModel([{"start": 0.25, "end": 2.0, "text": " Begin now."}, {"start": 2.1, "end": 3.0, "text": "Agenda first."}])
    monkeypatch.setattr(voice, "get_whisper_model", lambda name=None: model)
    data_dir = main.get_settings().data_dir
    voice.recordings_dir()
    before_data, before_notes = all_files(data_dir), all_files(notes_dir)
    session_before = voice.SESSION.status()

    response = client.post(
        "/api/voice/transcribe-chunk",
        files={"file": ("chunk.wav", wav_bytes(np.zeros(16000 * 4, dtype=np.float32), 16000), "audio/wav")},
        data={"offset_seconds": "12.5", "previous_text": "So, the frame."},
    )

    assert response.status_code == 200, response.text
    assert response.json() == {
        "segments": [{"start": 12.75, "end": 14.5, "text": "Begin now."}, {"start": 14.6, "end": 15.5, "text": "Agenda first."}],
        "text": "Begin now. Agenda first.",
    }
    assert model.calls[0][1]["initial_prompt"] == "So, the frame."
    assert list(voice.recordings_dir().iterdir()) == []
    assert all_files(data_dir) == before_data
    assert all_files(notes_dir) == before_notes
    assert voice.SESSION.status() == session_before


def test_transcribe_chunk_endpoint_reads_browser_webm(client, monkeypatch):
    model = FakeLiveModel([{"start": 0.0, "end": 0.9, "text": "Beep."}])
    monkeypatch.setattr(voice, "get_whisper_model", lambda name=None: model)
    response = client.post("/api/voice/transcribe-chunk", files={"file": ("chunk.webm", opus_bytes("webm"), "audio/webm")})
    assert response.status_code == 200, response.text
    assert response.json()["text"] == "Beep."


def test_transcribe_chunk_endpoint_with_an_empty_upload_is_empty(client, monkeypatch):
    monkeypatch.setattr(voice, "get_whisper_model", lambda name=None: pytest.fail("Whisper isn't needed"))
    response = client.post("/api/voice/transcribe-chunk", files={"file": ("chunk.wav", b"", "audio/wav")})
    assert response.status_code == 200
    assert response.json() == {"segments": [], "text": ""}


def test_transcribe_chunk_endpoint_refuses_bad_input(client, monkeypatch):
    monkeypatch.setattr(voice, "get_whisper_model", lambda name=None: pytest.fail("Whisper isn't needed"))
    chunk = wav_bytes(np.zeros(16000, dtype=np.float32), 16000)
    url = "/api/voice/transcribe-chunk"

    assert client.post(url, files={"file": ("notes.txt", b"hello", "text/plain")}).status_code == 400
    assert client.post(url, files={"file": ("chunk.wav", b"garbage" * 20, "audio/wav")}).status_code == 400
    assert client.post(url, files={"file": ("chunk.wav", chunk, "audio/wav")}, data={"offset_seconds": "-1"}).status_code == 422
    assert client.post(url, files={"file": ("chunk.wav", chunk, "audio/wav")}, data={"previous_text": "x" * 501}).status_code == 422
    assert client.post(url, data={"offset_seconds": "0"}).status_code == 422


def test_transcribe_chunk_endpoint_refuses_oversized_uploads(client, monkeypatch):
    assert main.MAX_VOICE_CHUNK_BYTES == 5 * 1024 * 1024
    monkeypatch.setattr(voice, "get_whisper_model", lambda name=None: pytest.fail("Whisper isn't needed"))
    monkeypatch.setattr(main, "MAX_VOICE_CHUNK_BYTES", 1024)
    big = wav_bytes(np.zeros(16000, dtype=np.float32), 16000)
    response = client.post("/api/voice/transcribe-chunk", files={"file": ("chunk.wav", big, "audio/wav")})
    assert response.status_code == 413


def test_transcribe_chunk_endpoint_reports_a_model_failure_as_500(client, monkeypatch):
    def broken(name=None):
        raise RuntimeError("no model")

    monkeypatch.setattr(voice, "get_whisper_model", broken)
    chunk = wav_bytes(np.zeros(16000, dtype=np.float32), 16000)
    response = client.post("/api/voice/transcribe-chunk", files={"file": ("chunk.wav", chunk, "audio/wav")})
    assert response.status_code == 500
