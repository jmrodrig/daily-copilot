import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import agent
import cad_inventor
import cad_rules
import cad_tools
import cad_vault
import database
import file_layer
import main
import spaces
from config import Settings
from schemas import AccessMode, ChatMessage, ChatResponse, ChatRole, ProposedVaultCheckin, VaultCheckinFileItem


@pytest.fixture
def settings(monkeypatch, tmp_path):
    settings = Settings(
        _env_file=None,
        gemini_api_key="test-key",
        chat_model="gemini/test-model",
        data_dir=tmp_path / "data",
        vault_local_root=tmp_path / "CAD",
    )
    monkeypatch.setattr(agent, "get_settings", lambda: settings)
    monkeypatch.setattr(cad_tools, "get_settings", lambda: settings)
    monkeypatch.setattr(main, "get_settings", lambda: settings)
    return settings


def tool_call(name, arguments, call_id="call-1"):
    return SimpleNamespace(id=call_id, function=SimpleNamespace(name=name, arguments=json.dumps(arguments)))


def reply(content=None, tool_calls=None):
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content, tool_calls=tool_calls))])


@pytest.fixture
def model(monkeypatch):
    script, calls = [], []

    def completion(**kwargs):
        calls.append({**kwargs, "messages": list(kwargs["messages"])})
        return script.pop(0)

    monkeypatch.setattr(agent.litellm, "completion", completion)
    return SimpleNamespace(script=script, calls=calls)


@pytest.fixture
def client(notes_dir, settings, monkeypatch):
    monkeypatch.setattr(main, "init_db", lambda: None)
    with TestClient(main.app) as client:
        yield client


def chat(client, text, mode="ask_first", **extra):
    body = {"messages": [{"role": "user", "content": text}], "access_mode": mode, **extra}
    return client.post("/api/chat", json=body)


def offered(call):
    return {t["function"]["name"] for t in call.get("tools", [])}


# --- Schemas --------------------------------------------------------------------------------------------


def test_chat_response_omits_empty_proposed_checkins():
    assert "proposed_checkins" not in ChatResponse(reply="x").model_dump()
    assert "proposed_checkins" not in json.loads(ChatResponse(reply="x").model_dump_json())
    full = ChatResponse(reply="x", proposed_checkins=[ProposedVaultCheckin(comment="c")]).model_dump(mode="json")
    assert full["proposed_checkins"][0]["comment"] == "c"


def test_ordinary_chat_response_is_unchanged(client, model):
    model.script.append(reply("Hello"))
    body = chat(client, "hi").json()
    assert set(body) == {"reply", "proposed_edits", "written_paths", "tool_calls"}
    assert "tools" in model.calls[0] and not offered(model.calls[0]) & set(cad_tools.CAD_TOOLS)


# --- CAD mode switching -----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "/inventor check the deck",
        "  /vault-learn $/Projects/P5002",
        "/LEARN-CAD C:\\CAD",
        "[The user is looking at Today]\n\n[Saved prompt /vault-learn]\nInstruction\n\nUser input: P5002",
    ],
)
def test_slash_commands_switch_cad_mode_on(text):
    assert agent.effective_cad_mode(False, [ChatMessage(role=ChatRole.USER, content=text)])


def test_other_messages_leave_cad_mode_as_asked():
    plain = [ChatMessage(role=ChatRole.USER, content="what is /inventor?")]
    assert agent.effective_cad_mode(False, plain) is False
    assert agent.effective_cad_mode(True, plain) is True


def test_cad_tools_by_access_mode():
    assert "propose_cad_rule" not in cad_tools.tool_names(AccessMode.READ_ONLY)
    assert "vault_propose_checkin" not in cad_tools.tool_names(AccessMode.READ_ONLY)
    ask = cad_tools.tool_names(AccessMode.ASK_FIRST)
    assert {"propose_cad_rule", "vault_propose_checkin"} <= set(ask) and "inventor_run_com" not in ask
    assert {"vault_checkout", "vault_undo_checkout", "inventor_run_com"} <= set(cad_tools.tool_names("write_directly"))
    assert not any("checkin" in n and n != "vault_propose_checkin" for n in cad_tools.tool_names("write_directly"))


def test_cad_mode_offers_cad_tools_and_a_guide(client, model):
    model.script.append(reply("Done"))
    assert chat(client, "look at Vault", cad_mode=True).status_code == 200
    call = model.calls[0]
    assert {"vault_search", "cad_inspect_file", "propose_cad_rule", "search_notes"} <= offered(call)
    assert "CAD MODE is on" in call["messages"][0]["content"]


def test_cad_slash_command_turns_the_tools_on_without_the_toggle(client, model):
    model.script.append(reply("Done"))
    chat(client, "/vault-learn $/Projects/P5002")
    assert "vault_search" in offered(model.calls[0])


def test_cad_tools_are_unknown_when_cad_mode_is_off(client, model):
    model.script += [reply(tool_calls=[tool_call("vault_status", {})]), reply("ok")]
    body = chat(client, "status").json()
    assert body["tool_calls"] == [{"name": "vault_status", "arguments": {}, "ok": False}]
    assert "Unknown tool" in model.calls[1]["messages"][-1]["content"]


def test_read_only_cad_mode_has_no_proposal_tools(client, model):
    model.script.append(reply("Done"))
    chat(client, "x", mode="read_only", cad_mode=True)
    names = offered(model.calls[0])
    assert "vault_search" in names and not names & {"propose_cad_rule", "vault_propose_checkin", "vault_checkout"}


# --- Rules are always cards -------------------------------------------------------------------------------------


@pytest.mark.parametrize("mode", ["ask_first", "write_directly"])
def test_cad_rules_are_proposed_never_written(client, model, notes_dir, mode):
    args = {"topic": "Deck", "rule_title": "Deck rule", "rule_body": "Use d0.", "evidence_files": ["C:\\CAD\\Deck.ipt"]}
    model.script += [reply(tool_calls=[tool_call("propose_cad_rule", args)]), reply("Proposed a rule.")]

    body = chat(client, "learn", mode=mode, cad_mode=True).json()

    assert [e["path"] for e in body["proposed_edits"]] == ["CAD Rules/Autodesk Inventor CAD Rules.md"]
    assert body["written_paths"] == [] and not (notes_dir / "CAD Rules").exists()
    assert body["tool_calls"][0]["name"] == "propose_cad_rule" and body["tool_calls"][0]["ok"] is True
    assert "rule_body" not in body["tool_calls"][0]["arguments"]


def test_approving_a_cad_rule_marks_the_folder_as_reference_data(client, notes_dir):
    edit = cad_rules.build_cad_rule_proposal(notes_dir, "Deck", "Deck rule", "Use d0.")
    response = client.post(
        "/api/notes/apply-edit",
        json={"space_id": 1, "path": edit.path, "content": edit.content, "frontmatter": edit.frontmatter, "base_hash": None},
    )
    assert response.status_code == 200 and response.json()["path"] == "CAD Rules/Autodesk Inventor CAD Rules.md"
    with database.SessionLocal() as db:
        assert spaces.reference_folders(db, 1) == ["CAD Rules"]


def test_checkin_proposals_reach_the_response(client, model, monkeypatch, settings):
    proposal = ProposedVaultCheckin(
        files=[VaultCheckinFileItem(path="C:\\CAD\\Keel.ipt", file_hash="abc", kind="part")], comment="Keel", warnings=["w"]
    )
    monkeypatch.setattr(cad_vault, "propose_vault_checkin", lambda paths, comment, keep, s=None: proposal)
    model.script += [
        reply(tool_calls=[tool_call("vault_propose_checkin", {"paths": ["C:\\CAD\\Keel.ipt"], "comment": "Keel"})]),
        reply("Approve the card."),
    ]
    body = chat(client, "check in", mode="write_directly", cad_mode=True).json()
    assert body["proposed_checkins"][0]["files"][0]["file_hash"] == "abc"
    assert body["tool_calls"][0]["ok"] is True


def test_checkout_through_the_agent_needs_write_directly(client, model, monkeypatch):
    seen = []
    monkeypatch.setattr(cad_vault, "call_bridge", lambda request, settings=None, timeout=60: seen.append(request) or {"ok": True})
    monkeypatch.setattr(cad_inventor, "inventor_status", lambda: {"ok": True, "documents": []})
    args = {"vault_path": "$/Projects/P5002/Deck.iam"}

    model.script += [reply(tool_calls=[tool_call("vault_checkout", args)]), reply("no")]
    assert chat(client, "co", mode="ask_first", cad_mode=True).json()["tool_calls"][0]["ok"] is False
    assert seen == []

    model.script += [reply(tool_calls=[tool_call("vault_checkout", args)]), reply("yes")]
    assert chat(client, "co", mode="write_directly", cad_mode=True).json()["tool_calls"][0]["ok"] is True
    assert [r["op"] for r in seen] == ["checkout"]


# --- Claude CLI wiring -------------------------------------------------------------------------------------------


def cli_turn(mode=AccessMode.ASK_FIRST, cad=True):
    return agent._Turn(mode, 1, cad)


def test_claude_cli_gets_the_cad_mcp_server(settings, notes_dir):
    turn = cli_turn()
    try:
        cmd = agent._cli_command("claude", "opus", turn, None, settings=settings)
        config_path = Path(cmd[cmd.index("--mcp-config") + 1])
        servers = json.loads(config_path.read_text(encoding="utf-8"))["mcpServers"]
        args = servers["cad"]["args"]
        assert args[0].endswith("cad_mcp.py") and args[args.index("--mode") + 1] == "ask_first"
        assert Path(args[args.index("--state-file") + 1]).parent == config_path.parent
        allowed = cmd[cmd.index("--allowedTools") + 1].split(",")
        assert "Read" in allowed and "mcp__cad__vault_search" in allowed and "mcp__cad__propose_cad_rule" in allowed
        assert "mcp__cad__vault_checkout" not in allowed and "mcp__cad__inventor_run_com" not in allowed
        assert str(settings.vault_local_root) in cmd and "--strict-mcp-config" in cmd
        assert "Read,Glob,Grep,WebSearch,WebFetch" in cmd
    finally:
        turn.cleanup()
    assert not config_path.exists()


def test_claude_cli_without_cad_is_unchanged(settings, notes_dir):
    cmd = agent._cli_command("claude", "opus", cli_turn(cad=False), None, settings=settings)
    assert not {"--mcp-config", "--allowedTools", "--strict-mcp-config"} & set(cmd)


def test_claude_cli_write_directly_allows_edit_tools(settings, notes_dir):
    turn = cli_turn(AccessMode.WRITE_DIRECTLY)
    try:
        cmd = agent._cli_command("claude", "opus", turn, None, settings=settings)
        allowed = cmd[cmd.index("--allowedTools") + 1].split(",")
        assert {"mcp__cad__vault_checkout", "mcp__cad__inventor_run_com"} <= set(allowed)
    finally:
        turn.cleanup()


def test_claude_cli_collects_proposals_from_the_state_file(settings, notes_dir):
    turn = cli_turn()
    try:
        agent._cli_command("claude", "opus", turn, None, settings=settings)
        edit = cad_rules.build_cad_rule_proposal(notes_dir, "Deck", "Deck rule", "Use d0.")
        checkin = ProposedVaultCheckin(comment="c")
        with open(turn._cad_state, "a", encoding="utf-8") as handle:
            handle.write(json.dumps({"kind": "proposed_edit", "data": edit.model_dump(mode="json")}) + "\n")
            handle.write(json.dumps({"kind": "proposed_checkin", "data": checkin.model_dump(mode="json")}) + "\n")
        response = agent._cli_response("Proposed.", [], turn)
    finally:
        turn.cleanup()
    assert [e.path for e in response.proposed_edits] == ["CAD Rules/Autodesk Inventor CAD Rules.md"]
    assert [c.comment for c in response.proposed_checkins] == ["c"]


def test_claude_cli_prompt_carries_the_cad_guide(settings, notes_dir):
    turn = cli_turn()
    messages = [ChatMessage(role=ChatRole.USER, content="inspect")]
    prompt = agent._cli_prompt(messages, AccessMode.ASK_FIRST, turn, 1, None)
    assert "CAD MODE is on" in prompt and "mcp__cad__" in prompt
    assert "CAD MODE" not in agent._cli_prompt(messages, AccessMode.ASK_FIRST, cli_turn(cad=False), 1, None)


def test_cad_mode_reaches_the_claude_cli_turn(settings, notes_dir, monkeypatch):
    seen = {}

    def fake_run(messages, mode, **kwargs):
        seen.update(kwargs)
        return ChatResponse(reply="ok")

    monkeypatch.setattr(agent, "_run_claude_cli", fake_run)
    agent.run_chat([ChatMessage(role=ChatRole.USER, content="hi")], AccessMode.ASK_FIRST, model="claude-opus-5-5", cad_mode=True)
    assert seen["cad_mode"] is True
    agent.run_chat([ChatMessage(role=ChatRole.USER, content="/inventor hi")], AccessMode.ASK_FIRST, model="claude-opus-5-5")
    assert seen["cad_mode"] is True
    agent.run_chat([ChatMessage(role=ChatRole.USER, content="hi")], AccessMode.ASK_FIRST, model="claude-opus-5-5")
    assert seen["cad_mode"] is False


def test_streamed_chat_forwards_cad_mode(client, monkeypatch):
    seen = {}

    def fake_stream(messages, mode, **kwargs):
        seen.update(kwargs)
        yield {"type": "done", "response": ChatResponse(reply="ok").model_dump(mode="json")}

    monkeypatch.setattr(agent, "stream_chat", fake_stream)
    body = {"messages": [{"role": "user", "content": "hi"}], "access_mode": "ask_first", "cad_mode": True}
    assert client.post("/api/chat/stream", json=body).status_code == 200
    assert seen["cad_mode"] is True


# --- Endpoints ---------------------------------------------------------------------------------------------------


def test_cad_status_endpoint(client, monkeypatch, settings):
    monkeypatch.setattr(cad_inventor, "inventor_status", lambda: {"ok": True, "running": False, "documents": []})
    monkeypatch.setattr(cad_vault, "vault_status", lambda s=None: {"ok": True, "connected": False, "auth_source": "local_workspace"})
    body = client.get("/api/cad/status").json()
    assert body["inventor"]["running"] is False and body["vault"]["auth_source"] == "local_workspace"
    assert set(body) == {
        "inventor", "vault", "bridge_built", "addin_installed", "settings", "working_folder", "working_folder_exists",
        "rules_note_exists",
    }
    assert body["settings"]["use_vault"] is True and body["settings"]["rules_note_path"] == cad_rules.DEFAULT_RULES_NOTE
    assert body["working_folder"] == str(settings.vault_local_root) and body["working_folder_exists"] is False
    assert body["rules_note_exists"] is False
    assert client.get("/api/cad/status?space_id=99").status_code == 404


def test_cad_status_survives_failures(client, monkeypatch):
    def boom(*a, **k):
        raise cad_inventor.CadError("no pywin32")

    monkeypatch.setattr(cad_inventor, "inventor_status", boom)
    monkeypatch.setattr(cad_vault, "vault_status", lambda s=None: (_ for _ in ()).throw(cad_vault.VaultError("bridge")))
    body = client.get("/api/cad/status").json()
    assert body["inventor"]["ok"] is False and body["vault"]["connected"] is False


def test_install_addin_endpoint(client, monkeypatch):
    monkeypatch.setattr(cad_vault, "install_addin", lambda settings=None: {"ok": True, "manifest": "m.addin", "restart_inventor": True})
    assert client.post("/api/cad/install-addin").json()["manifest"] == "m.addin"

    def fail(settings=None):
        raise cad_vault.VaultError("csc missing")

    monkeypatch.setattr(cad_vault, "install_addin", fail)
    failed = client.post("/api/cad/install-addin")
    assert failed.status_code == 500 and "csc missing" in failed.json()["detail"]


def checkin_body():
    return {"files": [{"path": "C:\\CAD\\Keel.ipt", "file_hash": "abc"}], "comment": "Keel", "keep_checked_out": False}


def test_apply_checkin_endpoint_maps_outcomes(client, monkeypatch):
    monkeypatch.setattr(
        cad_vault, "apply_vault_checkin",
        lambda request, db, settings=None: {"ok": True, "results": [{"path": request.files[0].path, "version": 3}]},
    )
    ok = client.post("/api/cad/apply-checkin", json=checkin_body())
    assert ok.status_code == 200 and ok.json()["results"][0]["version"] == 3

    def conflict(request, db, settings=None):
        raise cad_vault.CheckinConflict("Save in Inventor first: unsaved edits in Keel.ipt")

    monkeypatch.setattr(cad_vault, "apply_vault_checkin", conflict)
    saved = client.post("/api/cad/apply-checkin", json=checkin_body())
    assert saved.status_code == 409 and "Save in Inventor first" in saved.json()["detail"]

    def failure(request, db, settings=None):
        raise cad_vault.VaultError("outside the working folder")

    monkeypatch.setattr(cad_vault, "apply_vault_checkin", failure)
    assert client.post("/api/cad/apply-checkin", json=checkin_body()).status_code == 400
    assert client.post("/api/cad/apply-checkin", json={**checkin_body(), "files": []}).status_code == 422
    assert client.post("/api/cad/apply-checkin", json={**checkin_body(), "space_id": 99}).status_code == 404


def test_default_cad_prompts_are_seeded(client):
    commands = {p["command"]: p for p in client.get("/api/prompts?space_id=1").json()}
    assert {"/inventor", "/vault-learn", "/learn-cad"} <= set(commands)
    assert "propose_cad_rule" in commands["/vault-learn"]["instruction"]


def test_there_is_no_claude_memory_import_endpoint(client):
    assert client.post("/api/cad/import-claude-memory").status_code in (404, 405)


def test_ensure_rules_note_endpoint_creates_and_links_the_default_note(client, notes_dir):
    assert client.post("/api/cad/ensure-rules-note", json={"space_id": 99}).status_code == 404
    first = client.post("/api/cad/ensure-rules-note", json={"space_id": 1}).json()
    assert first["path"] == "CAD Rules/Autodesk Inventor CAD Rules.md" and first["created"] is True
    assert first["mcp_settings"]["inventor_vault"]["rules_note_path"] == first["path"]
    assert file_layer.read_note(first["path"], notes_dir=notes_dir)["content"].startswith("# Autodesk Inventor CAD Rules")
    assert client.post("/api/cad/ensure-rules-note", json={"space_id": 1}).json()["created"] is False
    folders = {f["name"]: f for f in client.get("/api/tree?space_id=1").json()["content"]["folders"]}
    assert folders["CAD Rules"]["is_reference"] is True
    assert client.get("/api/cad/status").json()["rules_note_exists"] is True


def test_space_mcp_settings_round_trip(client, tmp_path):
    folder = str(tmp_path / "Work")
    body = {
        "mcp_settings": {
            "inventor_vault": {"enabled": True, "use_vault": False, "inventor_working_folder": f"  {folder} ", "vault_folder": ""},
            "future_server": {"x": 1},
        }
    }
    saved = client.put("/api/spaces/1", json=body).json()["mcp_settings"]
    assert saved["inventor_vault"]["use_vault"] is False and saved["inventor_vault"]["inventor_working_folder"] == folder
    assert saved["inventor_vault"]["vault_folder"] is None and saved["future_server"] == {"x": 1}
    assert client.get("/api/spaces").json()[0]["mcp_settings"] == saved
    status = client.get("/api/cad/status").json()
    assert status["working_folder"] == folder and status["vault"]["skipped"] is True


def test_status_does_not_call_vault_in_working_folder_mode(client, monkeypatch):
    client.put("/api/spaces/1", json={"mcp_settings": {"inventor_vault": {"use_vault": False}}})
    monkeypatch.setattr(cad_inventor, "inventor_status", lambda: {"ok": True, "running": False, "documents": []})

    def boom(*a, **k):
        raise AssertionError("Vault was called")

    monkeypatch.setattr(cad_vault, "call_bridge", boom)
    body = client.get("/api/cad/status").json()
    assert body["vault"]["connected"] is False and body["working_folder"] is None


def test_apply_checkin_is_refused_without_vault(client):
    client.put("/api/spaces/1", json={"mcp_settings": {"inventor_vault": {"use_vault": False}}})
    assert client.post("/api/cad/apply-checkin", json=checkin_body()).status_code == 400


def test_pick_folder_endpoint(client, monkeypatch):
    import local_files

    seen = {}
    monkeypatch.setattr(local_files, "is_local_host", lambda host: True)

    def fake(initial_path=None, title=None):
        seen.update(initial_path=initial_path, title=title)
        return "C:\\Work"

    monkeypatch.setattr(local_files, "pick_folder", fake)
    body = {"initial_path": "C:\\", "title": "Pick"}
    assert client.post("/api/local-files/pick-folder", json=body).json() == {"path": "C:\\Work"}
    assert seen == {"initial_path": "C:\\", "title": "Pick"}
    monkeypatch.setattr(local_files, "pick_folder", lambda *a, **k: None)
    assert client.post("/api/local-files/pick-folder", json={}).json() == {"path": None}

    def unsupported(*a, **k):
        raise local_files.LocalFileError("Windows only")

    monkeypatch.setattr(local_files, "pick_folder", unsupported)
    assert client.post("/api/local-files/pick-folder", json={}).status_code == 400
    monkeypatch.setattr(local_files, "is_local_host", lambda host: False)
    assert client.post("/api/local-files/pick-folder", json={}).status_code == 403


def test_pick_folder_is_windows_only(monkeypatch):
    import local_files

    monkeypatch.setattr(local_files.sys, "platform", "linux")
    with pytest.raises(local_files.LocalFileError):
        local_files.pick_folder()


def test_default_cad_prompts_are_generic(client):
    prompts = client.get("/api/prompts?space_id=1").json()
    assert not any("spirit" in (p["instruction"] + p["description"]).lower() for p in prompts)


# --- Working folder routing ------------------------------------------------------------------------------------


def set_link(client, **link):
    assert client.put("/api/spaces/1", json={"mcp_settings": {"inventor_vault": link}}).status_code == 200


def test_working_folder_mode_offers_no_vault_write_tools():
    assert not set(cad_tools.tool_names("write_directly", use_vault=False)) & cad_tools.VAULT_ONLY_TOOLS
    assert cad_tools.VAULT_ONLY_TOOLS <= set(cad_tools.tool_names("write_directly"))
    names = {s["function"]["name"] for s in cad_tools.tool_specs("write_directly", use_vault=False)}
    assert "inventor_run_com" in names and "vault_search" in names and "vault_propose_checkin" not in names


def test_working_folder_mode_chat_skips_vault_and_reads_the_folder(client, model, monkeypatch, tmp_path):
    folder = tmp_path / "Work"
    folder.mkdir()
    (folder / "Keel.ipt").write_bytes(b"keel")
    set_link(client, use_vault=False, inventor_working_folder=str(folder))
    monkeypatch.setattr(cad_vault, "call_bridge", lambda *a, **k: (_ for _ in ()).throw(AssertionError("Vault was called")))
    model.script += [reply(tool_calls=[tool_call("vault_search", {"query": "keel"})]), reply("Found it.")]

    body = chat(client, "find", mode="write_directly", cad_mode=True).json()

    assert body["tool_calls"][0]["ok"] is True
    assert "vault_propose_checkin" not in offered(model.calls[0]) and "vault_checkout" not in offered(model.calls[0])
    found = json.loads(model.calls[1]["messages"][-1]["content"])
    assert [f["name"] for f in found["files"]] == ["Keel.ipt"] and found["source"] == "local_workspace_fallback"


def test_working_folder_mode_refuses_vault_tools(client, model):
    set_link(client, use_vault=False)
    model.script += [reply(tool_calls=[tool_call("vault_checkout", {"vault_path": "$/a.ipt"})]), reply("no")]
    body = chat(client, "co", mode="write_directly", cad_mode=True).json()
    assert body["tool_calls"][0]["ok"] is False and "Unknown tool" in model.calls[1]["messages"][-1]["content"]


def test_no_working_folder_gives_a_clear_error(client, model, settings):
    settings.vault_local_root = None
    set_link(client, use_vault=False)
    model.script += [reply(tool_calls=[tool_call("vault_list_folder", {})]), reply("none")]
    chat(client, "ls", cad_mode=True)
    assert "No working folder is set" in model.calls[1]["messages"][-1]["content"]


def test_the_space_vault_folder_overrides_the_default(client, model, monkeypatch, tmp_path):
    folder = tmp_path / "VaultFolder"
    folder.mkdir()
    (folder / "A.ipt").write_bytes(b"a")
    set_link(client, vault_folder=str(folder))
    monkeypatch.setattr(cad_vault, "call_bridge", lambda *a, **k: {"ok": False, "not_connected": True})
    model.script += [reply(tool_calls=[tool_call("vault_list_folder", {})]), reply("ok")]
    chat(client, "ls", cad_mode=True)
    listed = json.loads(model.calls[1]["messages"][-1]["content"])
    assert [f["name"] for f in listed["files"]] == ["A.ipt"]


def test_a_disabled_link_turns_cad_mode_off(client, model):
    set_link(client, enabled=False)
    model.script.append(reply("Hello"))
    chat(client, "/inventor hi", cad_mode=True)
    assert not offered(model.calls[0]) & set(cad_tools.CAD_TOOLS)


def test_proposals_target_the_linked_rules_note(client, model, notes_dir):
    file_layer.write_note("Notes/Inventor.md", "# Inventor\n", {}, "write_directly", notes_dir=notes_dir)
    set_link(client, rules_note_path="Notes/Inventor.md")
    args = {"topic": "Deck", "rule_title": "Deck rule", "rule_body": "Use d0."}
    model.script += [reply(tool_calls=[tool_call("propose_cad_rule", args)]), reply("Proposed.")]
    body = chat(client, "learn", cad_mode=True).json()
    assert [e["path"] for e in body["proposed_edits"]] == ["Notes/Inventor.md"]


def test_a_linked_note_outside_reference_folders_is_put_in_the_prompt(client, model, notes_dir):
    file_layer.write_note("Notes/Inventor.md", "# Inventor\n\nAlways name sketches S-.\n", {}, "write_directly", notes_dir=notes_dir)
    set_link(client, rules_note_path="Notes/Inventor.md")
    model.script.append(reply("ok"))
    chat(client, "hi", cad_mode=True)
    system = model.calls[0]["messages"][0]["content"]
    assert '<cad_rules_note path="Notes/Inventor.md">' in system and "Always name sketches S-." in system


def test_a_linked_note_in_a_reference_folder_is_not_repeated(client, model, notes_dir):
    client.post("/api/cad/ensure-rules-note", json={"space_id": 1})
    model.script.append(reply("ok"))
    chat(client, "hi", cad_mode=True)
    system = model.calls[0]["messages"][0]["content"]
    assert "<cad_rules_note" not in system and "Autodesk Inventor CAD Rules" in system  # in the Reference Data block


def test_claude_cli_without_a_working_folder_adds_no_directory(settings, notes_dir):
    settings.vault_local_root = None
    turn = cli_turn()
    try:
        cmd = agent._cli_command("claude", "opus", turn, None, settings=settings)
        assert "--mcp-config" in cmd and cmd.count("--add-dir") == 1  # only the notes folder
        args = json.loads(Path(cmd[cmd.index("--mcp-config") + 1]).read_text(encoding="utf-8"))["mcpServers"]["cad"]["args"]
        assert "--working-root" not in args and "--use-vault" in args
    finally:
        turn.cleanup()


def test_claude_cli_passes_the_space_link_to_the_mcp_server(settings, notes_dir, tmp_path):
    from schemas import InventorVaultMcpSettings

    work = tmp_path / "Work"
    work.mkdir()
    link = InventorVaultMcpSettings(use_vault=False, inventor_working_folder=str(work), rules_note_path="Notes/R.md")
    turn = cli_turn(AccessMode.WRITE_DIRECTLY)
    turn.cad = cad_tools.CadToolbox(AccessMode.WRITE_DIRECTLY, 1, root=turn.root, settings=settings, mcp=link)
    turn.use_vault = False
    try:
        cmd = agent._cli_command("claude", "opus", turn, None, settings=settings)
        args = json.loads(Path(cmd[cmd.index("--mcp-config") + 1]).read_text(encoding="utf-8"))["mcpServers"]["cad"]["args"]
        assert "--no-use-vault" in args and args[args.index("--working-root") + 1] == str(work)
        assert args[args.index("--rules-note") + 1] == "Notes/R.md"
        allowed = cmd[cmd.index("--allowedTools") + 1].split(",")
        assert "mcp__cad__inventor_run_com" in allowed and "mcp__cad__vault_checkout" not in allowed
        assert str(work) in cmd
    finally:
        turn.cleanup()
