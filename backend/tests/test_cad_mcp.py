import io
import json

import pytest

import cad_mcp
import cad_tools
from config import Settings


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path / "data", vault_local_root=tmp_path / "CAD")


def server(mode, tmp_path, notes_dir, settings):
    toolbox = cad_tools.CadToolbox(mode, 1, root=notes_dir, settings=settings)
    return cad_mcp.Server(toolbox, tmp_path / "state.jsonl")


def rpc(srv, method, params=None, id=1):
    return srv.handle({"jsonrpc": "2.0", "id": id, "method": method, "params": params or {}})


def test_initialize_and_notifications(tmp_path, notes_dir, settings):
    srv = server("ask_first", tmp_path, notes_dir, settings)
    reply = rpc(srv, "initialize", {"protocolVersion": "2025-03-26"})
    assert reply["result"]["protocolVersion"] == "2025-03-26"
    assert reply["result"]["serverInfo"]["name"] == "cad" and "tools" in reply["result"]["capabilities"]
    assert srv.handle({"jsonrpc": "2.0", "method": "notifications/initialized"}) is None
    assert rpc(srv, "ping")["result"] == {}
    assert rpc(srv, "nope")["error"]["code"] == -32601


@pytest.mark.parametrize(
    "mode,present,absent",
    [
        ("read_only", {"vault_search", "cad_inspect_file"}, {"propose_cad_rule", "vault_propose_checkin", "vault_checkout", "inventor_run_com"}),
        ("ask_first", {"vault_search", "propose_cad_rule", "vault_propose_checkin"}, {"vault_checkout", "vault_undo_checkout", "inventor_run_com"}),
        ("write_directly", {"vault_search", "propose_cad_rule", "vault_propose_checkin", "vault_checkout", "inventor_run_com"}, set()),
    ],
)
def test_tools_are_filtered_by_access_mode(tmp_path, notes_dir, settings, mode, present, absent):
    names = {t["name"] for t in rpc(server(mode, tmp_path, notes_dir, settings), "tools/list")["result"]["tools"]}
    assert present <= names and not (absent & names)
    assert all(n.startswith(("vault_", "cad_", "inventor_", "propose_")) for n in names)
    assert "vault_checkin" not in names  # there is no tool that checks in by itself


def test_every_tool_has_a_schema(tmp_path, notes_dir, settings):
    for tool in rpc(server("write_directly", tmp_path, notes_dir, settings), "tools/list")["result"]["tools"]:
        assert tool["description"] and tool["inputSchema"]["type"] == "object"


def test_unavailable_and_failing_tools_return_errors_not_crashes(tmp_path, notes_dir, settings):
    srv = server("read_only", tmp_path, notes_dir, settings)
    denied = rpc(srv, "tools/call", {"name": "vault_checkout", "arguments": {"vault_path": "$/a.ipt"}})["result"]
    assert denied["isError"] is True and "Unknown tool" in denied["content"][0]["text"]
    bad = rpc(srv, "tools/call", {"name": "vault_search", "arguments": {"nonsense": 1}})["result"]
    assert bad["isError"] is True and "Bad arguments" in bad["content"][0]["text"]
    assert rpc(srv, "tools/call", {"arguments": {}})["error"]["code"] == -32602


def test_proposing_a_rule_records_an_edit_in_the_state_file(tmp_path, notes_dir, settings):
    srv = server("write_directly", tmp_path, notes_dir, settings)  # even in WRITE DIRECTLY: a card, never a write
    reply = rpc(
        srv,
        "tools/call",
        {"name": "propose_cad_rule", "arguments": {"topic": "Deck", "rule_title": "Deck rule", "rule_body": "Use d0."}},
    )["result"]
    assert reply["isError"] is False and json.loads(reply["content"][0]["text"])["status"] == "proposed"
    assert not (notes_dir / "CAD Rules").exists()

    edits, checkins = cad_mcp.read_state_file(tmp_path / "state.jsonl")
    assert checkins == [] and edits[0]["path"] == "CAD Rules/Autodesk Inventor CAD Rules.md" and edits[0]["previous_content"] is None


def test_proposing_a_checkin_records_a_checkin(tmp_path, notes_dir, settings, monkeypatch):
    from schemas import ProposedVaultCheckin

    monkeypatch.setattr(
        cad_tools.cad_vault, "propose_vault_checkin",
        lambda paths, comment, keep, s=None: ProposedVaultCheckin(comment=comment, keep_checked_out=keep, warnings=["w"]),
    )
    srv = server("ask_first", tmp_path, notes_dir, settings)
    reply = rpc(srv, "tools/call", {"name": "vault_propose_checkin", "arguments": {"paths": ["a.ipt"], "comment": "Fix"}})["result"]
    assert json.loads(reply["content"][0]["text"])["warnings"] == ["w"]
    _edits, checkins = cad_mcp.read_state_file(tmp_path / "state.jsonl")
    assert checkins[0]["comment"] == "Fix"


def test_serve_loop_answers_each_line_and_survives_garbage(tmp_path, notes_dir, settings):
    srv = server("read_only", tmp_path, notes_dir, settings)
    lines = [
        json.dumps({"jsonrpc": "2.0", "id": 1, "method": "ping"}),
        "not json",
        "",
        json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        json.dumps({"jsonrpc": "2.0", "id": 2, "method": "ping"}),
    ]
    out = io.StringIO()
    srv.serve(io.StringIO("\n".join(lines) + "\n"), out)
    replies = [json.loads(l) for l in out.getvalue().splitlines()]
    assert [r.get("id") for r in replies] == [1, None, 2]
    assert replies[1]["error"]["code"] == -32700


def test_read_state_file_skips_junk(tmp_path):
    path = tmp_path / "s.jsonl"
    path.write_text('junk\n{"kind": "other", "data": {}}\n{"kind": "proposed_edit", "data": {"path": "a.md"}}\n', encoding="utf-8")
    assert cad_mcp.read_state_file(path) == ([{"path": "a.md"}], [])
    assert cad_mcp.read_state_file(tmp_path / "missing") == ([], [])


def test_the_server_script_speaks_json_rpc_over_stdio(tmp_path):
    """End to end in a real subprocess: stdout carries only protocol messages."""
    import subprocess
    import sys

    script = cad_mcp.BACKEND_DIR / "cad_mcp.py"
    request = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}) + "\n"
    proc = subprocess.run(
        [sys.executable, str(script), "--mode", "read_only", "--state-file", str(tmp_path / "s.jsonl")],
        input=request, capture_output=True, text=True, timeout=60, cwd=tmp_path,
    )
    lines = proc.stdout.splitlines()
    assert len(lines) == 1 and json.loads(lines[0])["id"] == 1
    assert "vault_search" in {t["name"] for t in json.loads(lines[0])["result"]["tools"]}


def test_tools_list_leaves_out_vault_write_tools_without_vault(tmp_path, notes_dir, settings):
    from schemas import InventorVaultMcpSettings

    link = InventorVaultMcpSettings(use_vault=False, inventor_working_folder=str(tmp_path))
    toolbox = cad_tools.CadToolbox("write_directly", 1, root=notes_dir, settings=settings, mcp=link)
    names = {t["name"] for t in cad_mcp.Server(toolbox, None).list_tools()}
    assert "vault_search" in names and "inventor_run_com" in names
    assert not names & cad_tools.VAULT_ONLY_TOOLS
    assert toolbox.settings.vault_local_root == tmp_path


def test_the_server_script_takes_the_space_link_from_flags(tmp_path):
    import subprocess
    import sys

    request = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}) + "\n"
    proc = subprocess.run(
        [sys.executable, str(cad_mcp.BACKEND_DIR / "cad_mcp.py"), "--mode", "write_directly", "--no-use-vault",
         "--working-root", str(tmp_path), "--rules-note", "Notes/R.md"],
        input=request, capture_output=True, text=True, timeout=60, cwd=tmp_path,
    )
    names = {t["name"] for t in json.loads(proc.stdout.splitlines()[0])["result"]["tools"]}
    assert "inventor_run_com" in names and "vault_checkout" not in names and "vault_propose_checkin" not in names
