import base64
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import agent
import illustrations
import main
from config import Settings
from illustrations import IllustrationError, IllustrationScene, extract_illustration_blocks, parse_illustration_scene
from schemas import AccessMode, ChatAttachment, ChatMessage

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 24


@pytest.fixture
def settings(monkeypatch):
    settings = Settings(_env_file=None, gemini_api_key="test-key", chat_model="gemini/test-model")
    monkeypatch.setattr(agent, "get_settings", lambda: settings)
    return settings


@pytest.fixture
def client(notes_dir, settings, monkeypatch):
    monkeypatch.setattr(main, "init_db", lambda: None)
    with TestClient(main.app) as client:
        yield client


@pytest.fixture
def model(monkeypatch):
    """Replace litellm.completion with a script of responses, so tests never call the real API."""
    script, calls = [], []

    def completion(**kwargs):
        calls.append({**kwargs, "messages": list(kwargs["messages"])})
        return script.pop(0)

    monkeypatch.setattr(agent.litellm, "completion", completion)
    return SimpleNamespace(script=script, calls=calls)


@pytest.fixture
def cli(monkeypatch):
    """Replace the `claude` CLI with a script of outputs, so tests never run the real one."""
    script, runs = [], []
    monkeypatch.setattr(agent.shutil, "which", lambda name: "C:/npm/claude.cmd" if name == "claude" else None)

    def run(cmd, **kwargs):
        runs.append({"cmd": cmd, **kwargs})
        return SimpleNamespace(stdout=script.pop(0), stderr="", returncode=0)

    monkeypatch.setattr(agent.subprocess, "run", run)
    return SimpleNamespace(script=script, runs=runs)


def cli_result(text):
    events = [{"type": "system", "subtype": "init"}, {"type": "result", "subtype": "success", "result": text}]
    return "\n".join(json.dumps(e) for e in events) + "\n"


def reply(content):
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content, tool_calls=None))])


def upload(client, name, data, content_type):
    response = client.post("/api/notes/image", files={"file": (name, data, content_type)}, data={"space_id": "1"})
    assert response.status_code == 200
    return {"name": name, "url": response.json()["url"], "size": len(data), "content_type": content_type}


def asset_file(notes_dir, attachment):
    return notes_dir / ".assets" / attachment["url"].split("/api/notes/image/")[1].split("?")[0]


# --- Multimodal image attachments ---------------------------------------------


def test_message_without_images_stays_plain_text(client, notes_dir):
    attachment = upload(client, "loads.csv", b"part,kg\nkeel,1200\n", "text/csv")
    message = ChatMessage(role="user", content="Sum the loads", attachments=[attachment])

    content = agent._litellm_message_content(message, notes_dir)

    assert content == agent._message_text(message, notes_dir)


@pytest.mark.parametrize(("name", "mime"), [("sketch.png", "image/png"), ("photo.JPG", "image/jpeg"), ("a.webp", "image/webp")])
def test_image_attachment_is_sent_as_a_base64_data_url(client, notes_dir, name, mime):
    attachment = upload(client, name, PNG, mime)
    message = ChatMessage(role="user", content="Refine this sketch", attachments=[attachment])

    content = agent._litellm_message_content(message, notes_dir)

    assert isinstance(content, list) and len(content) == 2
    # The text part is exactly what a text-only model gets: the message and the attachment's path.
    assert content[0] == {"type": "text", "text": agent._message_text(message, notes_dir)}
    assert f'[Attached file: "{name}"' in content[0]["text"]
    assert content[1] == {
        "type": "image_url",
        "image_url": {"url": f"data:{mime};base64,{base64.b64encode(PNG).decode('ascii')}"},
    }


def test_text_and_image_attachments_mix(client, notes_dir):
    text = upload(client, "notes.md", b"# Bracket\n2x M12", "text/markdown")
    image = upload(client, "board.png", PNG, "image/png")
    message = ChatMessage(role="user", content="Draw it", attachments=[text, image])

    content = agent._litellm_message_content(message, notes_dir)

    assert [part["type"] for part in content] == ["text", "image_url"]
    assert "2x M12" in content[0]["text"] and '"board.png"' in content[0]["text"]


def test_oversized_image_is_not_inlined(client, notes_dir, monkeypatch):
    attachment = upload(client, "huge.png", PNG, "image/png")
    monkeypatch.setattr(agent, "MAX_IMAGE_ATTACHMENT_BYTES", len(PNG) - 1)

    content = agent._litellm_message_content(ChatMessage(role="user", content="Hi", attachments=[attachment]), notes_dir)

    assert isinstance(content, str) and '"huge.png"' in content


def test_image_at_the_size_limit_is_inlined(client, notes_dir, monkeypatch):
    attachment = upload(client, "edge.png", PNG, "image/png")
    monkeypatch.setattr(agent, "MAX_IMAGE_ATTACHMENT_BYTES", len(PNG))

    content = agent._litellm_message_content(ChatMessage(role="user", content="Hi", attachments=[attachment]), notes_dir)

    assert isinstance(content, list)


def test_image_deleted_after_upload_is_skipped(client, notes_dir):
    attachment = upload(client, "gone.png", PNG, "image/png")
    asset_file(notes_dir, attachment).unlink()

    content = agent._litellm_message_content(ChatMessage(role="user", content="Hi", attachments=[attachment]), notes_dir)

    assert isinstance(content, str) and "not found in this space's files" in content


@pytest.mark.parametrize(
    "url",
    [
        "/api/notes/image/0123456789abcdef0123456789abcdef.png?space_id=1",  # well-formed, but not stored
        "/api/notes/image/..%2F..%2Fsecret.png?space_id=1",  # traversal: not an asset name
        "/api/notes/image/..\\..\\secret.png",
        "https://example.com/sketch.png",  # not an asset URL
        "file:///C:/Windows/secret.png",
    ],
)
def test_missing_or_foreign_image_is_never_read(notes_dir, url, tmp_path):
    (tmp_path / "secret.png").write_bytes(PNG)
    attachment = ChatAttachment(name="x.png", url=url)

    assert agent._resolve_attachment_path(attachment, notes_dir) is None
    content = agent._litellm_message_content(ChatMessage(role="user", content="Hi", attachments=[attachment]), notes_dir)
    assert isinstance(content, str) and "not found in this space's files" in content


def test_resolve_attachment_path_finds_a_stored_asset(client, notes_dir):
    attachment = upload(client, "deck.png", PNG, "image/png")

    path = agent._resolve_attachment_path(ChatAttachment(**attachment), notes_dir)

    assert path == asset_file(notes_dir, attachment).resolve() and path.read_bytes() == PNG


def test_non_image_binary_is_not_inlined(client, notes_dir):
    attachment = upload(client, "hull.dwg", b"AC1027\x00\x00", "application/octet-stream")

    content = agent._litellm_message_content(ChatMessage(role="user", content="Hi", attachments=[attachment]), notes_dir)

    assert isinstance(content, str)


def test_litellm_turn_sends_images_as_multimodal_content(client, model):
    attachment = upload(client, "whiteboard-sketch.png", PNG, "image/png")
    model.script.append(reply("Here is the refined drawing."))
    payload = {"messages": [{"role": "user", "content": "Refine my sketch", "attachments": [attachment]}]}

    assert client.post("/api/chat", json=payload).json()["reply"] == "Here is the refined drawing."
    system, user = model.calls[0]["messages"][0], model.calls[0]["messages"][-1]
    assert isinstance(system["content"], str) and "```illustration" in system["content"]
    assert user["role"] == "user" and isinstance(user["content"], list)
    assert user["content"][0]["type"] == "text" and "Refine my sketch" in user["content"][0]["text"]
    assert user["content"][1]["image_url"]["url"].startswith("data:image/png;base64,")


def test_litellm_turn_keeps_text_only_messages_as_strings(client, model):
    model.script.append(reply("Hello."))

    client.post("/api/chat", json={"messages": [{"role": "user", "content": "Hi"}]})

    assert all(isinstance(m["content"], str) for m in model.calls[0]["messages"])


# --- Prompts --------------------------------------------------------------------


def test_cli_guides_ask_to_inspect_attached_images():
    assert "Attached images" in agent._CLI_TOOLS_GUIDE and "with Read" in agent._CLI_TOOLS_GUIDE
    assert "Attached images" in agent._GEMINI_TOOLS_GUIDE and "with read_file" in agent._GEMINI_TOOLS_GUIDE
    assert "local path" in agent._CLI_TOOLS_GUIDE and "local path" in agent._GEMINI_TOOLS_GUIDE


@pytest.mark.parametrize("mode", list(AccessMode))
def test_system_prompt_documents_illustrations(mode):
    system = agent.SYSTEM_PROMPT.format(today="2026-11-27", write_rules="", space_name="S", space_id=1, context="")

    assert "Technical Illustrations (SVG SceneSpec)" in system and "```illustration" in system
    assert "`+X` right and `+Y` up" in system and "no trailing commas" in system
    # Every top-level field of the scene is documented.
    for field in IllustrationScene.model_fields.values():
        assert f"`{field.alias}`" in system, field.alias
    for key in ["exaggeratedPoints", "startAngle", "endAngle", "fillBelow", "toOrigin", "offsetPx", "section-cut"]:
        assert key in system, key
    assert "Revisions:" in system and "pinned" in system


def test_system_prompt_omits_extra_details_unless_requested():
    system = agent.SYSTEM_PROMPT.format(today="2026-11-27", write_rules="", space_name="S", space_id=1, context="")

    assert "do NOT add extra details, header subtitles, legends or footer readouts unless the user explicitly asks" in system
    assert "leave `subtitle` and `readouts` out by default" in system
    assert "place them inside the illustration body, on the SVG canvas" in system
    assert "for key results (reactions" not in system


def test_claude_cli_prompt_includes_illustration_rules_and_image_path(client, cli, notes_dir):
    attachment = upload(client, "markup.png", PNG, "image/png")
    cli.script.append(cli_result("Revised."))
    payload = {
        "messages": [{"role": "user", "content": "Apply my redlines", "attachments": [attachment]}],
        "model": "claude-opus-4-6",
    }

    assert client.post("/api/chat", json=payload).json()["reply"] == "Revised."
    prompt = cli.runs[0]["input"]
    assert "Technical Illustrations (SVG SceneSpec)" in prompt
    assert "always open the file at the attachment's `local path` with Read" in prompt
    assert f"local path: {asset_file(notes_dir, attachment).resolve()}" in prompt
    assert "base64" not in prompt  # The CLI reads the image itself; it is never inlined.


# --- IllustrationScene ------------------------------------------------------------

BEAM = {
    "id": "beam-4m",
    "title": "Simply supported steel beam",
    "subtitle": "12 kN point load at x = 1.5 m",
    "units": "m",
    "aspect": "free",
    "grid": True,
    "exaggeration": {"defaultFactor": 50, "pivot": [0, 0], "label": "Deflection"},
    "shapes": [
        {
            "id": "beam",
            "kind": "polyline",
            "points": [[0, 0], [1.5, 0], [4, 0]],
            "exaggeratedPoints": [[0, 0], [1.5, -0.004], [4, 0]],
            "role": "primary",
            "hatch": "steel",
            "label": "IPE 200",
            "tooltip": "S355",
        }
    ],
    "markers": [
        {"id": "A", "glyph": "pin", "at": [0, 0], "label": "A", "anchor": "bottom"},
        {"id": "B", "glyph": "roller", "at": [4, 0], "label": "B", "priority": 2, "meta": {"Ry": "7.5 kN", "n": 1}},
    ],
    "vectors": [
        {"id": "P", "origin": [1.5, 1], "delta": [0, -1], "role": "force", "label": "12 kN"},
        {"id": "RA", "origin": [0, -1], "delta": [0, 0.94], "role": "reaction", "label": "7.5 kN"},
        {"id": "RB", "origin": [4, -1], "delta": [0, 0.56], "role": "reaction", "label": "4.5 kN"},
        {"id": "M", "origin": [1.5, 0], "role": "moment", "radius": 0.3, "ccw": False, "label": "11.25 kNm"},
        {
            "id": "q",
            "origin": [2, 0.6],
            "delta": [0, -0.5],
            "role": "force",
            "distributed": {"toOrigin": [4, 0.6], "toDelta": [0, -0.5], "count": 6},
        },
    ],
    "dimensions": [
        {"id": "L", "kind": "linear", "from": [0, 0], "to": [4, 0], "offsetPx": -40, "label": "4.0 m"},
        {"id": "a", "kind": "linear", "from": [0, 0], "to": [1.5, 0], "offsetPx": 30, "label": "1.5 m"},
    ],
    "readouts": [{"label": "Mmax", "value": "11.25 kNm", "tone": "accent"}],
}

BRACKET = {
    "id": "bracket",
    "title": "Mounting bracket",
    "units": "mm",
    "aspect": "isotropic",
    "bounds": {"x": [-20, 620], "y": [-20, 140]},
    "shapes": [
        {"id": "plate", "kind": "rect", "x": 0, "y": 0, "width": 600, "height": 120, "rx": 6, "role": "section", "hatch": "aluminum"},
        {"id": "hole-1", "kind": "circle", "cx": 60, "cy": 60, "r": 6.5, "role": "primary"},
        {"id": "hole-2", "kind": "circle", "cx": 540, "cy": 60, "r": 6.5, "role": "primary"},
        {"id": "fillet", "kind": "arc", "cx": 600, "cy": 120, "r": 20, "startAngle": 180, "endAngle": 270, "role": "construction"},
        {"id": "cl", "kind": "polyline", "points": [[-10, 60], [610, 60]], "role": "hidden"},
    ],
    "markers": [{"id": "w", "glyph": "weld", "at": [300, 0], "angle": 0}],
    "dimensions": [
        {"id": "len", "kind": "linear", "from": [0, 0], "to": [600, 0], "offsetPx": -30, "label": "600"},
        {"id": "h", "kind": "linear", "from": [600, 0], "to": [600, 120], "label": "120"},
        {"id": "diag", "kind": "aligned", "from": [0, 0], "to": [600, 120], "label": "611.9"},
        {"id": "d1", "kind": "diameter", "from": [53.5, 60], "to": [66.5, 60], "center": [60, 60], "label": "Ø13 (M12)"},
        {"id": "r1", "kind": "radius", "from": [600, 120], "to": [580, 120], "center": [600, 120], "label": "R20"},
        {"id": "ang", "kind": "angular", "from": [600, 0], "to": [600, 120], "center": [0, 0], "label": "11.3°"},
    ],
    "annotations": [{"id": "n1", "at": [60, 80], "text": "2x M12 clearance", "anchor": "top", "leader": True}],
}

HYDROSTATIC = {
    "id": "midship-section",
    "title": "Midship section, upright",
    "units": "m",
    "aspect": "isotropic",
    "datums": [
        {
            "id": "wl",
            "orientation": "horizontal",
            "value": 0.9,
            "label": "DWL",
            "style": "dashed",
            "fillBelow": {"color": "#3b82f6", "opacityTop": 0.25, "opacityBottom": 0.05},
        },
        {"id": "cl", "orientation": "vertical", "value": 0, "label": "CL", "style": "centerline"},
    ],
    "shapes": [
        {
            "id": "hull",
            "kind": "spline",
            "points": [[-2.4, 2.1], [-2.3, 0.8], [-1.6, 0.15], [0, 0], [1.6, 0.15], [2.3, 0.8], [2.4, 2.1]],
            "role": "primary",
            "hatch": "composite",
        },
        {
            "id": "submerged",
            "kind": "polygon",
            "points": [[-2.32, 0.9], [-1.6, 0.15], [0, 0], [1.6, 0.15], [2.32, 0.9]],
            "role": "envelope",
            "fill": "#3b82f6",
            "hatch": "fluid",
        },
    ],
    "markers": [
        {"id": "G", "glyph": "cg", "at": [0, 1.2], "label": "G", "meta": {"KG": "1.20 m"}},
        {"id": "B", "glyph": "cb", "at": [0, 0.55], "label": "B", "meta": {"KB": "0.55 m"}},
        {"id": "F", "glyph": "cf", "at": [0, 0.9], "label": "F"},
        {"id": "cut", "glyph": "section-cut", "at": [-2.6, 1], "angle": 90, "label": "A-A"},
    ],
    "vectors": [
        {"id": "W", "origin": [0, 1.2], "delta": [0, -0.8], "role": "force", "label": "Δ = 9.2 t"},
        {"id": "Fb", "origin": [0, 0.55], "delta": [0, 0.8], "role": "reaction", "label": "ρ g ∇"},
    ],
    "readouts": [
        {"label": "GM", "value": "0.84 m", "tone": "info"},
        {"label": "T", "value": "0.90 m"},
        {"label": "Freeboard", "value": "1.20 m", "tone": "warn"},
    ],
}


@pytest.mark.parametrize("fixture", [BEAM, BRACKET, HYDROSTATIC], ids=["beam", "cad-part", "hydrostatic"])
def test_fixture_scenes_validate_and_round_trip(fixture):
    scene = parse_illustration_scene(fixture)

    assert scene.id == fixture["id"] and len(scene.shapes) == len(fixture["shapes"])
    # camelCase out, as it came in: the JSON round-trips through the model unchanged.
    assert scene.to_json() == json.loads(json.dumps(fixture, ensure_ascii=False))
    assert parse_illustration_scene(json.dumps(fixture)).to_json() == scene.to_json()


def test_shapes_are_typed_by_kind():
    shapes = parse_illustration_scene(BRACKET).shapes

    assert [type(s).__name__ for s in shapes] == ["RectShape", "CircleShape", "CircleShape", "ArcShape", "PathShape"]
    assert shapes[3].start_angle == 180 and shapes[3].end_angle == 270


def test_minimal_scene_gets_defaults():
    scene = parse_illustration_scene({"id": "s", "title": "T", "shapes": []})

    assert scene.units == "" and scene.aspect == "isotropic" and scene.markers is None and scene.bounds is None


def test_unknown_keys_are_ignored():
    scene = parse_illustration_scene({**BEAM, "futureField": 1})

    assert "futureField" not in scene.to_json()


def _with(base, **changes):
    return {**json.loads(json.dumps(base)), **changes}


@pytest.mark.parametrize(
    "bad",
    [
        {"title": "No id", "shapes": []},
        {"id": "s", "title": "No shapes"},
        _with(BEAM, units="furlong"),
        _with(BEAM, aspect="squashed"),
        _with(BEAM, bounds={"x": [5, 1], "y": [0, 1]}),
        _with(BEAM, shapes=[{"id": "x", "kind": "hexagon", "points": [[0, 0], [1, 1]], "role": "primary"}]),
        _with(BEAM, shapes=[{"id": "x", "kind": "polygon", "points": [[0, 0], [1, 1]], "role": "primary"}]),
        _with(BEAM, shapes=[{"id": "x", "kind": "polyline", "points": [[0, 0], [1, 1]], "exaggeratedPoints": [[0, 0]], "role": "primary"}]),
        _with(BEAM, shapes=[{"id": "x", "kind": "polyline", "points": [[0, 0, 0], [1, 1, 1]], "role": "primary"}]),
        _with(BEAM, shapes=[{"id": "x", "kind": "rect", "x": 0, "y": 0, "width": -1, "height": 1, "role": "primary"}]),
        _with(BEAM, shapes=[{"id": "x", "kind": "circle", "cx": 0, "cy": 0, "r": 0, "role": "primary"}]),
        _with(BEAM, shapes=[{"id": "x", "kind": "circle", "cx": 0, "cy": 0, "r": 1, "role": "decoration"}]),
        _with(BEAM, shapes=[{"id": "x", "kind": "rect", "x": 0, "y": 0, "width": 1, "height": 1, "role": "primary", "hatch": "cheese"}]),
        _with(BEAM, shapes=[BEAM["shapes"][0], BEAM["shapes"][0]]),
        _with(BEAM, markers=[{"id": "m", "glyph": "star", "at": [0, 0]}]),
        _with(BEAM, vectors=[{"id": "v", "origin": [0, 0], "role": "force"}]),
        _with(BEAM, dimensions=[{"id": "d", "kind": "linear", "from": [0, 0], "to": [1, 0]}]),
        _with(BEAM, dimensions=[{"id": "d", "kind": "angular", "from": [0, 0], "to": [1, 0], "label": "30°"}]),
        _with(BEAM, readouts=[{"label": "x", "value": "1", "tone": "loud"}]),
        _with(BEAM, datums=[{"id": "d", "orientation": "diagonal", "value": 0}]),
    ],
)
def test_invalid_scenes_are_rejected(bad):
    with pytest.raises(IllustrationError):
        parse_illustration_scene(bad)


@pytest.mark.parametrize("bad", ['{"id": "s", "title": "T", "shapes": [],}', "[1, 2]", "not json"])
def test_invalid_json_text_is_rejected(bad):
    with pytest.raises(IllustrationError):
        parse_illustration_scene(bad)


# --- extract_illustration_blocks --------------------------------------------------


def fence(scene, info="illustration", ticks="```"):
    body = scene if isinstance(scene, str) else json.dumps(scene, indent=2, ensure_ascii=False)
    return f"{ticks}{info}\n{body}\n{ticks}"


def test_extracts_every_valid_block_in_order():
    markdown = "\n\n".join(
        [
            "Here is the beam:",
            fence(BEAM),
            "And the bracket, with a Python snippet in between:",
            "```python\nprint('not an illustration')\n```",
            fence(BRACKET, ticks="````"),
            "Done.",
        ]
    )

    scenes = extract_illustration_blocks(markdown)

    assert [s["id"] for s in scenes] == ["beam-4m", "bracket"]
    assert scenes[0] == parse_illustration_scene(BEAM).to_json()


def test_skips_invalid_blocks_and_keeps_the_valid_ones():
    markdown = "\n".join(
        [
            fence('{"id": "broken", "title": "T", "shapes": [],}'),  # trailing comma
            fence({"id": "nope", "title": "No shapes"}),
            fence(HYDROSTATIC),
        ]
    )

    assert [s["id"] for s in extract_illustration_blocks(markdown)] == ["midship-section"]


def test_unclosed_block_is_not_extracted():
    assert extract_illustration_blocks("Drawing…\n```illustration\n{\"id\": \"beam\", \"title\"") == []


def test_other_languages_and_plain_text_have_no_blocks():
    assert extract_illustration_blocks("```json\n" + json.dumps(BEAM) + "\n```") == []
    assert extract_illustration_blocks("") == []
    assert extract_illustration_blocks("Use an ```illustration block.") == []


def test_handles_crlf_line_endings():
    markdown = fence(BEAM).replace("\n", "\r\n")

    assert [s["id"] for s in extract_illustration_blocks(markdown)] == ["beam-4m"]


def test_module_exports():
    assert callable(illustrations.extract_illustration_blocks) and issubclass(IllustrationError, ValueError)
