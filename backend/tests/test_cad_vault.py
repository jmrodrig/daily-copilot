import json
import os
import stat
from types import SimpleNamespace

import pytest
from sqlalchemy import select

import cad_inventor
import cad_vault
import database
from config import Settings
from models import HistoryRecord
from schemas import ApplyVaultCheckinRequest, VaultCheckinFileItem


@pytest.fixture
def root(tmp_path):
    root = tmp_path / "CAD Workspace"
    (root / "Projects" / "P5002").mkdir(parents=True)
    (root / "Projects" / "P5002" / "Deck.iam").write_bytes(b"deck")
    (root / "Projects" / "P5002" / "Keel.ipt").write_bytes(b"keel")
    (root / "Projects" / "P5002" / "Keel.idw").write_bytes(b"drawing")
    (root / "Projects" / "P5002" / "_V").mkdir()
    (root / "Projects" / "P5002" / "_V" / "Keel_old.ipt").write_bytes(b"old")
    (root / "OldVersions").mkdir()
    (root / "OldVersions" / "Ancient.ipt").write_bytes(b"ancient")
    return root


@pytest.fixture
def settings(tmp_path, root):
    return Settings(_env_file=None, data_dir=tmp_path / "data", vault_local_root=root, vault_password="s3cret")


@pytest.fixture
def offline(monkeypatch):
    """No Vault session at all: the bridge says not_connected."""
    calls = []

    def call(request, settings=None, timeout=60):
        calls.append(request)
        return {"ok": False, "not_connected": True, "reason": "no vault"}

    monkeypatch.setattr(cad_vault, "call_bridge", call)
    return calls


@pytest.fixture
def inventor(monkeypatch):
    """A fake Inventor session: `state['dirty']` lists unsaved documents; no children by default."""
    state = {"dirty": [], "children": {}}
    monkeypatch.setattr(cad_inventor, "get_dirty_open_documents", lambda: list(state["dirty"]))
    monkeypatch.setattr(
        cad_inventor,
        "inventor_status",
        lambda: {"ok": True, "running": True, "documents": [{"path": p, "dirty": True} for p in state["dirty"]]},
    )
    monkeypatch.setattr(cad_inventor, "get_cad_child_paths", lambda p: state["children"].get(str(p), []))
    return state


# --- Paths -----------------------------------------------------------------------------------------


def test_vault_and_local_paths_map_both_ways(settings, root):
    local = cad_vault.vault_to_local("$/Projects/P5002/Deck.iam", settings)
    assert local == root / "Projects" / "P5002" / "Deck.iam"
    assert cad_vault.local_to_vault(local, settings) == "$/Projects/P5002/Deck.iam"
    assert cad_vault.local_to_vault(root, settings) == "$"
    assert cad_vault.local_to_vault(root.parent / "elsewhere.ipt", settings) is None


def test_vault_path_cannot_escape_the_working_folder(settings):
    with pytest.raises(cad_vault.VaultError):
        cad_vault.vault_to_local("$/../secrets.txt", settings)


# --- Local workspace fallback -------------------------------------------------------------------------


def test_status_falls_back_to_the_local_workspace(settings, offline):
    status = cad_vault.vault_status(settings)
    assert status["connected"] is False
    assert status["auth_source"] == "local_workspace"
    assert status["source"] == "local_workspace_fallback"
    assert status["reason"] == "no vault"


def test_search_falls_back_and_skips_old_versions(settings, offline):
    result = cad_vault.vault_search("keel", settings=settings)
    assert result["source"] == "local_workspace_fallback" and result["auth_source"] == "local_workspace"
    assert sorted(f["name"] for f in result["files"]) == ["Keel.idw", "Keel.ipt"]
    assert {f["vault_path"] for f in result["files"]} == {"$/Projects/P5002/Keel.idw", "$/Projects/P5002/Keel.ipt"}

    everything = cad_vault.vault_search("", settings=settings, include_old_versions=True)
    assert {"Keel_old.ipt", "Ancient.ipt"} <= {f["name"] for f in everything["files"]}


def test_search_filters_by_extension_folder_and_limit(settings, offline):
    only_parts = cad_vault.vault_search("", vault_folder="$/Projects/P5002", extensions=["ipt"], settings=settings)
    assert [f["name"] for f in only_parts["files"]] == ["Keel.ipt"]
    limited = cad_vault.vault_search("", limit=1, settings=settings)
    assert limited["count"] == 1 and limited["truncated"] is True


def test_search_reports_read_only_files(settings, offline, root):
    keel = root / "Projects" / "P5002" / "Keel.ipt"
    os.chmod(keel, stat.S_IREAD)
    try:
        files = {f["name"]: f for f in cad_vault.vault_search("keel", settings=settings)["files"]}
        assert files["Keel.ipt"]["read_only"] is True
        assert files["Keel.idw"]["read_only"] is False
    finally:
        os.chmod(keel, stat.S_IWRITE | stat.S_IREAD)


def test_list_folder_falls_back(settings, offline):
    listing = cad_vault.vault_list_folder("$/Projects", settings=settings)
    assert [f["vault_path"] for f in listing["folders"]] == ["$/Projects/P5002"]
    top = cad_vault.vault_list_folder("$", settings=settings)
    assert [f["name"] for f in top["folders"]] == ["Projects"]  # OldVersions is skipped
    inner = cad_vault.vault_list_folder("$/Projects/P5002", settings=settings)
    assert [f["name"] for f in inner["folders"]] == []  # _V is skipped
    assert sorted(f["name"] for f in inner["files"]) == ["Deck.iam", "Keel.idw", "Keel.ipt"]


def test_file_details_falls_back_with_children(settings, offline, inventor, root):
    deck = root / "Projects" / "P5002" / "Deck.iam"
    keel = root / "Projects" / "P5002" / "Keel.ipt"
    inventor["children"][str(deck)] = [str(keel)]
    details = cad_vault.vault_file_details("$/Projects/P5002/Deck.iam", settings)
    assert details["auth_source"] == "local_workspace"
    assert details["uses"][0]["vault_path"] == "$/Projects/P5002/Keel.ipt"
    with pytest.raises(cad_vault.VaultError):
        cad_vault.vault_file_details("$/Projects/P5002/Nope.iam", settings)


# --- The bridge process --------------------------------------------------------------------------------


def test_bridge_env_carries_vault_settings_and_scrub_masks_the_password(settings):
    env = cad_vault.bridge_env(settings)
    assert env["COPILOT_VAULT_PASSWORD"] == "s3cret"
    assert env["COPILOT_VAULT_AUTH"] == "standard"
    assert "COPILOT_VAULT_SERVER" not in env
    assert cad_vault.scrub("login s3cret failed", settings) == "login *** failed"


def test_call_bridge_never_leaks_the_password(settings, monkeypatch, tmp_path):
    exe = tmp_path / "VaultBridge.exe"
    exe.write_bytes(b"")
    monkeypatch.setattr(cad_vault, "ensure_bridge", lambda s=None: exe)
    monkeypatch.setattr(
        cad_vault.subprocess, "run", lambda *a, **k: SimpleNamespace(stdout="boom with s3cret inside", stderr="", returncode=1)
    )
    with pytest.raises(cad_vault.VaultError) as error:
        cad_vault.call_bridge({"op": "status"}, settings)
    assert "s3cret" not in str(error.value) and "***" in str(error.value)


def test_call_bridge_sends_json_on_stdin(settings, monkeypatch, tmp_path):
    exe = tmp_path / "VaultBridge.exe"
    exe.write_bytes(b"")
    seen = {}

    def run(cmd, **kwargs):
        seen.update(cmd=cmd, input=kwargs["input"], env=kwargs["env"], timeout=kwargs["timeout"])
        return SimpleNamespace(stdout='{"ok": true, "connected": true}', stderr="", returncode=0)

    monkeypatch.setattr(cad_vault, "ensure_bridge", lambda s=None: exe)
    monkeypatch.setattr(cad_vault.subprocess, "run", run)
    assert cad_vault.call_bridge({"op": "status"}, settings) == {"ok": True, "connected": True}
    assert json.loads(seen["input"]) == {"op": "status"}
    assert seen["timeout"] == 60 and seen["env"]["COPILOT_VAULT_PASSWORD"] == "s3cret"


def test_failed_server_operation_raises_but_unreachable_vault_does_not(settings, monkeypatch):
    monkeypatch.setattr(cad_vault, "call_bridge", lambda *a, **k: {"ok": False, "error": "Folder not found"})
    with pytest.raises(cad_vault.VaultError, match="Folder not found"):
        cad_vault.vault_list_folder("$/Nope", settings=settings)

    def broken(*a, **k):
        raise cad_vault.VaultError("bridge not built")

    monkeypatch.setattr(cad_vault, "call_bridge", broken)
    assert cad_vault.vault_status(settings)["auth_source"] == "local_workspace"


def test_server_results_pass_through(settings, monkeypatch):
    reply = {"ok": True, "files": [{"name": "A.ipt"}], "auth_source": "inventor_addin"}
    seen = []
    monkeypatch.setattr(cad_vault, "call_bridge", lambda request, settings=None, timeout=60: seen.append(request) or reply)
    assert cad_vault.vault_search("a", extensions=[".ipt"], settings=settings) == reply
    assert seen[0]["op"] == "search" and seen[0]["limit"] == 50 and seen[0]["extensions"] == [".ipt"]


def test_acquire_readonly_uses_the_working_copy_and_never_checks_out(settings, offline, monkeypatch):
    local = cad_vault.fetch_readonly("$/Projects/P5002/Deck.iam", settings)
    assert local.name == "Deck.iam" and offline == []  # no bridge call needed

    asked = []

    def call(request, settings=None, timeout=60):
        asked.append(request)
        target = cad_vault.cache_dir(settings_) / "Remote.ipt"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"x")
        return {"ok": True, "local_path": str(target)}

    settings_ = settings
    monkeypatch.setattr(cad_vault, "call_bridge", call)
    fetched = cad_vault.fetch_readonly("$/Projects/P5002/Remote.ipt", settings)
    assert fetched.parent == cad_vault.cache_dir(settings)
    assert [r["op"] for r in asked] == ["acquire_readonly"]


def test_acquire_without_vault_or_local_copy_fails_clearly(settings, offline):
    with pytest.raises(cad_vault.VaultError, match="isn't in the local workspace"):
        cad_vault.fetch_readonly("$/Projects/P5002/Remote.ipt", settings)


# --- Check-out policy ----------------------------------------------------------------------------------


@pytest.mark.parametrize("mode,cad", [("read_only", True), ("ask_first", True), ("write_directly", False)])
def test_checkout_is_refused_outside_write_directly_cad_mode(settings, offline, inventor, mode, cad):
    with pytest.raises(cad_vault.VaultError, match="WRITE DIRECTLY"):
        cad_vault.vault_checkout("$/Projects/P5002/Deck.iam", access_mode=mode, cad_mode=cad, settings=settings)
    with pytest.raises(cad_vault.VaultError, match="WRITE DIRECTLY"):
        cad_vault.vault_undo_checkout("$/Projects/P5002/Deck.iam", access_mode=mode, cad_mode=cad, settings=settings)
    assert offline == []


def test_checkout_refused_when_inventor_has_unsaved_edits(settings, offline, inventor, root):
    inventor["dirty"] = [str(root / "Projects" / "P5002" / "Deck.iam")]
    with pytest.raises(cad_vault.VaultError, match="unsaved edits"):
        cad_vault.vault_checkout("$/Projects/P5002/Deck.iam", access_mode="write_directly", cad_mode=True, settings=settings)
    assert offline == []


def test_checkout_calls_the_bridge_in_write_directly(settings, inventor, monkeypatch):
    asked = []
    monkeypatch.setattr(cad_vault, "call_bridge", lambda request, settings=None, timeout=60: asked.append(request) or {"ok": True})
    cad_vault.vault_checkout("$/Projects/P5002/Deck.iam", access_mode="write_directly", cad_mode=True, settings=settings)
    cad_vault.vault_undo_checkout("$/Projects/P5002/Deck.iam", access_mode="write_directly", cad_mode=True, settings=settings)
    assert [r["op"] for r in asked] == ["checkout", "undo_checkout"]


def test_checkout_without_vault_fails(settings, offline, inventor):
    with pytest.raises(cad_vault.VaultError, match="can't check out"):
        cad_vault.vault_checkout("$/Projects/P5002/Deck.iam", access_mode="write_directly", cad_mode=True, settings=settings)


# --- Check-in: always approval-gated ---------------------------------------------------------------------


def test_propose_orders_bottom_up_and_hashes_files(settings, offline, inventor, root):
    folder = root / "Projects" / "P5002"
    deck, keel, drawing = folder / "Deck.iam", folder / "Keel.ipt", folder / "Keel.idw"
    inventor["children"][str(deck)] = [str(keel)]
    inventor["children"][str(drawing)] = [str(deck)]
    inventor["dirty"] = [str(keel)]

    proposal = cad_vault.propose_vault_checkin([str(drawing), str(deck), str(keel)], " Rework keel ", keep_checked_out=True, settings=settings)

    assert [f.kind for f in proposal.files] == ["part", "assembly", "drawing"]
    assert [f.path for f in proposal.files] == [str(keel), str(deck), str(drawing)]
    assert proposal.comment == "Rework keel" and proposal.keep_checked_out is True
    assert proposal.files[0].file_hash == cad_inventor.sha256_file(keel)
    assert proposal.files[1].child_vault_paths == ["$/Projects/P5002/Keel.ipt"]
    assert proposal.dirty_documents == [str(keel)]
    assert any("Unsaved edits" in w for w in proposal.warnings)
    assert any("reachable" in w for w in proposal.warnings)  # Vault is offline in this test


def test_propose_marks_derived_parts_between_parts_and_assemblies(settings, offline, inventor, root):
    folder = root / "Projects" / "P5002"
    base, derived = folder / "Keel.ipt", folder / "Derived.ipt"
    derived.write_bytes(b"derived")
    inventor["children"][str(derived)] = [str(base)]
    proposal = cad_vault.propose_vault_checkin([str(derived), str(folder / "Deck.iam"), str(base)], settings=settings)
    assert [(os.path.basename(f.path), f.kind) for f in proposal.files] == [
        ("Keel.ipt", "part"),
        ("Derived.ipt", "derived_part"),
        ("Deck.iam", "assembly"),
    ]


def test_propose_rejects_files_outside_the_working_folder(settings, offline, inventor, tmp_path):
    stray = tmp_path / "stray.ipt"
    stray.write_bytes(b"x")
    with pytest.raises(cad_vault.VaultError, match="outside"):
        cad_vault.propose_vault_checkin([str(stray)], settings=settings)
    with pytest.raises(cad_vault.VaultError, match="No such file"):
        cad_vault.propose_vault_checkin(["$/Projects/P5002/Missing.ipt"], settings=settings)
    with pytest.raises(cad_vault.VaultError, match="at least one"):
        cad_vault.propose_vault_checkin([], settings=settings)


def test_propose_reports_vault_state_when_connected(settings, inventor, monkeypatch, root):
    monkeypatch.setattr(cad_vault, "vault_status", lambda s=None: {"connected": True})
    monkeypatch.setattr(
        cad_vault,
        "vault_file_details",
        lambda path, s=None: {"version": 4, "checked_out": True, "checked_out_to_me": False, "checked_out_by": "ANOTHER-PC"},
    )
    proposal = cad_vault.propose_vault_checkin(["$/Projects/P5002/Keel.ipt"], settings=settings)
    assert proposal.files[0].current_version == 4 and proposal.files[0].checked_out_to_me is False
    assert any("ANOTHER-PC" in w for w in proposal.warnings)


def checkin_request(root, *names, comment="Approved"):
    folder = root / "Projects" / "P5002"
    return ApplyVaultCheckinRequest(
        files=[VaultCheckinFileItem(path=str(folder / n), file_hash=cad_inventor.sha256_file(folder / n)) for n in names],
        comment=comment,
    )


def test_apply_refuses_while_inventor_has_unsaved_edits(settings, offline, inventor, root):
    inventor["dirty"] = [str(root / "Projects" / "P5002" / "Keel.ipt")]
    with database.SessionLocal() as db, pytest.raises(cad_vault.CheckinConflict, match="Save in Inventor first"):
        cad_vault.apply_vault_checkin(checkin_request(root, "Keel.ipt"), db, settings)
    assert offline == []


def test_apply_refuses_a_file_changed_since_proposal(settings, offline, inventor, root):
    request = checkin_request(root, "Keel.ipt")
    (root / "Projects" / "P5002" / "Keel.ipt").write_bytes(b"changed after proposal")
    with database.SessionLocal() as db, pytest.raises(cad_vault.CheckinConflict, match="changed since"):
        cad_vault.apply_vault_checkin(request, db, settings)
    assert offline == []


def test_apply_checks_in_bottom_up_and_records_history(settings, inventor, monkeypatch, root):
    folder = root / "Projects" / "P5002"
    inventor["children"][str(folder / "Deck.iam")] = [str(folder / "Keel.ipt")]
    inventor["children"][str(folder / "Keel.idw")] = [str(folder / "Deck.iam")]
    asked = []

    def call(request, settings=None, timeout=60):
        asked.append(request)
        return {"ok": True, "version": 7, "auth_source": "inventor_addin"}

    monkeypatch.setattr(cad_vault, "call_bridge", call)
    request = checkin_request(root, "Keel.idw", "Deck.iam", "Keel.ipt")
    request.keep_checked_out = True

    with database.SessionLocal() as db:
        result = cad_vault.apply_vault_checkin(request, db, settings)
        rows = db.scalars(select(HistoryRecord).where(HistoryRecord.entity_type == "VaultFile")).all()

    assert result["ok"] is True
    assert [r["op"] for r in asked] == ["checkin"] * 3
    assert [os.path.basename(r["local_path"]) for r in asked] == ["Keel.ipt", "Deck.iam", "Keel.idw"]
    assert asked[1]["child_vault_paths"] == ["$/Projects/P5002/Keel.ipt"]
    assert asked[0]["comment"] == "Approved" and asked[0]["keep_checked_out"] is True
    assert asked[0]["vault_path"] == "$/Projects/P5002/Keel.ipt" and asked[0]["vault_folder"] == "$/Projects/P5002"
    assert {(r.action, r.source, r.entity_id) for r in rows} == {
        ("checkin", "copilot_vault_approved", "$/Projects/P5002/Keel.ipt"),
        ("checkin", "copilot_vault_approved", "$/Projects/P5002/Deck.iam"),
        ("checkin", "copilot_vault_approved", "$/Projects/P5002/Keel.idw"),
    }
    assert rows[0].snapshot["version"] == 7


def test_apply_stops_when_vault_is_unreachable(settings, offline, inventor, root):
    with database.SessionLocal() as db:
        result = cad_vault.apply_vault_checkin(checkin_request(root, "Keel.ipt"), db, settings)
    assert result["ok"] is False and "reachable" in result["error"] and result["results"] == []


def test_apply_ignores_client_supplied_paths_outside_the_working_folder(settings, offline, inventor, tmp_path):
    stray = tmp_path / "stray.ipt"
    stray.write_bytes(b"x")
    request = ApplyVaultCheckinRequest(files=[VaultCheckinFileItem(path=str(stray), file_hash=cad_inventor.sha256_file(stray))])
    with database.SessionLocal() as db, pytest.raises(cad_vault.VaultError, match="outside"):
        cad_vault.apply_vault_checkin(request, db, settings)


# --- Working folder and Inventor working folder mode ---------------------------------------------------------------


def test_working_root_follows_the_spaces_mode(settings, tmp_path):
    from schemas import InventorVaultMcpSettings

    link = InventorVaultMcpSettings()
    assert cad_vault.working_root(link, settings) == settings.vault_local_root  # the default
    assert cad_vault.working_root(link.model_copy(update={"vault_folder": str(tmp_path / "V")}), settings) == tmp_path / "V"
    direct = link.model_copy(update={"use_vault": False, "vault_folder": str(tmp_path / "V")})
    assert cad_vault.working_root(direct, settings) is None  # the Vault folder isn't used without Vault
    direct.inventor_working_folder = str(tmp_path / "W")
    assert cad_vault.working_root(direct, settings) == tmp_path / "W"
    assert cad_vault.settings_for_space(direct, settings).vault_local_root == tmp_path / "W"
    assert settings.vault_local_root != tmp_path / "W"  # the shared settings are untouched


def test_without_vault_the_bridge_is_never_called(settings, monkeypatch):
    monkeypatch.setattr(cad_vault, "call_bridge", lambda *a, **k: pytest.fail("the bridge must not be called"))
    monkeypatch.setattr(cad_inventor, "get_cad_child_paths", lambda path: [])
    status = cad_vault.vault_status(settings, use_vault=False)
    assert status["connected"] is False and status["auth_source"] == "local_workspace" and "not used" in status["reason"]
    found = cad_vault.vault_search("keel", settings=settings, use_vault=False)
    assert [f["name"] for f in found["files"]] == ["Keel.idw", "Keel.ipt"]
    listing = cad_vault.vault_list_folder("$/Projects", settings=settings, use_vault=False)
    assert [f["name"] for f in listing["folders"]] == ["P5002"]
    details = cad_vault.vault_file_details("$/Projects/P5002/Keel.ipt", settings, use_vault=False)
    assert details["local_path"].endswith("Keel.ipt")
    assert cad_vault.vault_acquire_readonly("$/Projects/P5002/Keel.ipt", settings, use_vault=False)["checked_out"] is False


def test_no_working_folder_is_reported_not_crashed(settings):
    empty = settings.model_copy(update={"vault_local_root": None})
    status = cad_vault.vault_status(empty, use_vault=False)
    assert status["local_root"] is None and status["local_root_exists"] is False
    assert cad_vault.local_to_vault("C:\anywhere\a.ipt", empty) is None
    with pytest.raises(cad_vault.VaultError, match="No working folder"):
        cad_vault.vault_search("x", settings=empty, use_vault=False)
