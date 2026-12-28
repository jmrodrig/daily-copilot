import contextlib
from types import SimpleNamespace

import pytest

import cad_inventor
import file_layer
from config import Settings


# --- Fake COM ---------------------------------------------------------------------------------------------


class Doc:
    """A fake Inventor document: attributes as the real COM object has them."""

    def __init__(self, path, kind=12290, dirty=False, **attrs):
        self.FullFileName = path
        self.DisplayName = path.rsplit("\\", 1)[-1].rsplit("/", 1)[-1]
        self.DocumentType = kind
        self.Dirty = dirty
        self.ReadOnly = False
        self.closed = False
        self.__dict__.update(attrs)

    def Close(self):
        self.closed = True


def fake_session(monkeypatch, documents, active=None, bitmap=None):
    """Make `com_apartment` yield a fake client whose Inventor.Application holds `documents`."""
    app = SimpleNamespace(
        Documents=SimpleNamespace(VisibleDocuments=documents),
        ActiveDocument=active if active is not None else (documents[0] if documents else None),
        SoftwareVersion=SimpleNamespace(DisplayVersion="29.0"),
        ActiveView=SimpleNamespace(SaveAsBitmap=bitmap or (lambda path, w, h: None)),
        Name="Inventor",
    )
    entered = []

    @contextlib.contextmanager
    def apartment():
        entered.append("in")
        yield None, SimpleNamespace(GetActiveObject=lambda name: app, Dispatch=lambda name: None)
        entered.append("out")

    monkeypatch.setattr(cad_inventor, "com_apartment", apartment)
    return SimpleNamespace(app=app, entered=entered)


def modal(monkeypatch, running=True, blocking=False, dialog=None):
    monkeypatch.setattr(
        cad_inventor, "modal_dialog_blocking", lambda: {"running": running, "blocking": blocking, "dialog": dialog}
    )


# --- Modal dialog detection (no COM) ---------------------------------------------------------------------------


def test_modal_detection_reads_window_states(monkeypatch):
    monkeypatch.setattr(cad_inventor, "_inventor_window_states", lambda: [])
    assert cad_inventor.modal_dialog_blocking() == {"running": False, "blocking": False, "dialog": None}

    ok = [{"title": "Autodesk Inventor Professional 2025", "enabled": True, "popup_title": ""}]
    monkeypatch.setattr(cad_inventor, "_inventor_window_states", lambda: ok)
    assert cad_inventor.modal_dialog_blocking()["blocking"] is False

    stuck = [{"title": "Autodesk Inventor Professional 2025", "enabled": False, "popup_title": "Save changes?"}]
    monkeypatch.setattr(cad_inventor, "_inventor_window_states", lambda: stuck)
    assert cad_inventor.modal_dialog_blocking() == {"running": True, "blocking": True, "dialog": "Save changes?"}


def test_status_does_not_touch_com_when_inventor_is_not_running(monkeypatch):
    modal(monkeypatch, running=False)
    monkeypatch.setattr(cad_inventor, "com_apartment", lambda: pytest.fail("COM must not be touched"))
    assert cad_inventor.inventor_status() == {"ok": True, "running": False, "documents": []}
    assert cad_inventor.get_dirty_open_documents() == []


def test_status_checks_for_a_modal_dialog_before_com(monkeypatch):
    modal(monkeypatch, blocking=True, dialog="Open File")
    monkeypatch.setattr(cad_inventor, "com_apartment", lambda: pytest.fail("COM must not be touched"))
    status = cad_inventor.inventor_status()
    assert status["modal_dialog_blocking"] is True and "Open File" in status["error"]
    assert cad_inventor.dirty_check_available() is False


def test_status_lists_visible_documents_with_dirty_and_read_only_state(monkeypatch):
    docs = [Doc("C:\\SY\\Deck.iam", 12291, dirty=True), Doc("C:\\SY\\Keel.ipt", 12290)]
    docs[1].ReadOnly = True
    session = fake_session(monkeypatch, docs)
    modal(monkeypatch)
    status = cad_inventor.inventor_status()
    assert status["running"] is True and status["version"] == "29.0"
    assert [(d["name"], d["type"], d["dirty"], d["read_only"], d["active"]) for d in status["documents"]] == [
        ("Deck.iam", "assembly", True, False, True),
        ("Keel.ipt", "part", False, True, False),
    ]
    assert cad_inventor.get_dirty_open_documents() == ["C:\\SY\\Deck.iam"]
    assert session.entered == ["in", "out", "in", "out"]  # CoInitialize / CoUninitialize around every call


# --- Live feature inspection ---------------------------------------------------------------------------------


class Feature:
    def __init__(self, name, health, **attrs):
        self.Name, self.HealthStatus, self.Suppressed = name, health, False
        self.__dict__.update(attrs)


class Forbidden:
    """Raises if anything but Count is used."""

    Count = 3

    def __iter__(self):
        raise AssertionError("NewFaces must never be iterated")

    def Item(self, i):
        raise AssertionError("NewFaces.Item must never be called")


class FailedDefinition:
    @property
    def Definition(self):
        raise AssertionError(".Definition of a failed feature must not be read")


def part_with_features(features):
    compdef = SimpleNamespace(
        Features=features,
        Sketches=[SimpleNamespace(Name="Sketch1")],
        WorkPlanes=[SimpleNamespace(Name="Mid Plane")],
        ReferenceComponents=SimpleNamespace(DerivedPartComponents=[SimpleNamespace(Name="Hull")]),
    )
    return Doc("C:\\SY\\Keel.ipt", 12290, ComponentDefinition=compdef)


def test_live_features_report_health_and_eop_without_unsafe_access(monkeypatch):
    replace = Feature("Replace Face1", 11776, Definition=SimpleNamespace(NewFaces=Forbidden()))
    failed = Feature("Fillet2", 11783)
    failed.__class__ = type("FailedFeature", (Feature, FailedDefinition), {})
    below = Feature("Extrude9", 11785)
    doc = part_with_features([Feature("Extrude1", 11776), replace, failed, below])
    fake_session(monkeypatch, [doc])
    modal(monkeypatch)

    result = cad_inventor.inventor_inspect_live_features()

    states = {f["name"]: f["state"] for f in result["features"]}
    assert states == {"Extrude1": "ok", "Replace Face1": "ok", "Fillet2": "failed", "Extrude9": "below_end_of_part"}
    assert next(f for f in result["features"] if f["name"] == "Replace Face1")["new_faces_count"] == 3
    assert result["failed_features"] == ["Fillet2"]
    assert result["end_of_part"] == {"at_bottom": False, "first_below_stop": "Extrude9", "below_count": 1}
    assert result["sketches"] == ["Sketch1"] and result["work_planes"] == ["Mid Plane"] and result["derived_links"] == ["Hull"]


def test_live_features_stop_on_a_modal_dialog(monkeypatch):
    modal(monkeypatch, blocking=True, dialog="Error")
    monkeypatch.setattr(cad_inventor, "com_apartment", lambda: pytest.fail("COM must not be touched"))
    assert cad_inventor.inventor_inspect_live_features()["modal_dialog_blocking"] is True


def test_live_features_need_a_running_inventor_and_an_open_document(monkeypatch):
    modal(monkeypatch, running=False)
    with pytest.raises(cad_inventor.CadError, match="not running"):
        cad_inventor.inventor_inspect_live_features()
    modal(monkeypatch)
    fake_session(monkeypatch, [])
    with pytest.raises(cad_inventor.CadError, match="No document"):
        cad_inventor.inventor_inspect_live_features()
    fake_session(monkeypatch, [Doc("C:\\SY\\Keel.ipt")])
    with pytest.raises(cad_inventor.CadError, match="not open"):
        cad_inventor.inventor_inspect_live_features("C:\\SY\\Other.ipt")


# --- View capture --------------------------------------------------------------------------------------------


def test_capture_view_saves_an_asset_in_the_space(monkeypatch, notes_dir):
    sizes = []

    def save(path, width, height):
        sizes.append((width, height))
        with open(path, "wb") as handle:
            handle.write(b"\x89PNG fake")

    fake_session(monkeypatch, [Doc("C:\\SY\\Deck.iam", 12291)], bitmap=save)
    modal(monkeypatch)

    result = cad_inventor.inventor_capture_view(1, 1200, 800)

    assert sizes == [(1200, 800)]
    assert result["active_document"] == "C:\\SY\\Deck.iam"
    assert result["url"] == f"/api/notes/image/{result['asset_name']}?space_id=1"
    assert result["markdown_image"] == f"![Inventor view]({result['url']})"
    assert file_layer.asset_path(result["asset_name"], notes_dir=notes_dir).read_bytes() == b"\x89PNG fake"


def test_capture_view_refuses_while_blocked(monkeypatch, notes_dir):
    modal(monkeypatch, blocking=True, dialog="x")
    assert cad_inventor.inventor_capture_view(1)["modal_dialog_blocking"] is True


# --- Script validation and guarded execution ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "script",
    [
        "part.ComponentDefinition.SetEndOfPartToTopOrBottom(False)",
        "$def.SetEndOfPartToTopOrBottom($false)",
        "compdef.SetEndOfPartToTopOrBottom( 0 )",
        "face = feature.Definition.NewFaces.Item(1)",
        "for f in feature.Definition.NewFaces:\n    print(f)",
        "foreach ($f in $x.NewFaces) { $f }",
        "foreach (var f in feature.NewFaces)",
        "replace.Definition = newDef",
        "vault.CheckinFile(file)",
        "VaultCheckin(path)",
    ],
)
def test_dangerous_scripts_are_refused(script):
    assert cad_inventor.validate_inventor_script(script)


@pytest.mark.parametrize(
    "script",
    [
        "print(app.ActiveDocument.FullFileName)",
        "compdef.SetEndOfPartToTopOrBottom(True)",
        "$def.SetEndOfPartToTopOrBottom($true)",
        "n = feature.Definition.NewFaces.Count",
        "if x.Definition == y: pass",
    ],
)
def test_safe_scripts_are_allowed(script):
    assert cad_inventor.validate_inventor_script(script) == []


@pytest.mark.parametrize("mode,cad", [("read_only", True), ("ask_first", True), ("write_directly", False)])
def test_run_com_needs_write_directly_and_cad_mode(monkeypatch, mode, cad):
    monkeypatch.setattr(cad_inventor, "modal_dialog_blocking", lambda: pytest.fail("must refuse first"))
    with pytest.raises(cad_inventor.CadError, match="WRITE DIRECTLY"):
        cad_inventor.inventor_run_com("print(1)", access_mode=mode, cad_mode=cad)


def test_run_com_refuses_dangerous_scripts_before_touching_inventor(monkeypatch):
    monkeypatch.setattr(cad_inventor, "modal_dialog_blocking", lambda: pytest.fail("must refuse first"))
    with pytest.raises(cad_inventor.CadError, match="refused"):
        cad_inventor.inventor_run_com(
            "d.SetEndOfPartToTopOrBottom(False)", access_mode="write_directly", cad_mode=True
        )
    with pytest.raises(cad_inventor.CadError, match="language"):
        cad_inventor.inventor_run_com("1", language="vbs", access_mode="write_directly", cad_mode=True)


def test_run_com_stops_on_a_modal_dialog(monkeypatch):
    modal(monkeypatch, blocking=True, dialog="Sketch error")
    result = cad_inventor.inventor_run_com("print(1)", access_mode="write_directly", cad_mode=True)
    assert result["modal_dialog_blocking"] is True


def test_run_com_runs_python_and_reports_dirty_state(monkeypatch):
    doc = Doc("C:\\SY\\Keel.ipt", 12290, ComponentDefinition=None)
    session = fake_session(monkeypatch, [doc])
    modal(monkeypatch)
    monkeypatch.setattr(cad_inventor, "_eop_snapshot", lambda app: {"at_bottom": True})

    result = cad_inventor.inventor_run_com(
        "app.ActiveDocument.Dirty = True\nprint('named', app.Name)", access_mode="write_directly", cad_mode=True
    )

    assert result["ok"] is True and result["output"] == "named Inventor\n"
    assert result["dirty_before"] == [] and result["dirty_after"] == ["C:\\SY\\Keel.ipt"]
    assert result["eop_moved"] is False
    assert session.entered.count("in") == session.entered.count("out") == 3


def test_run_com_reports_script_errors_and_marker_moves(monkeypatch):
    fake_session(monkeypatch, [Doc("C:\\SY\\Keel.ipt")])
    modal(monkeypatch)
    snapshots = iter([{"at_bottom": True}, {"at_bottom": False}])
    monkeypatch.setattr(cad_inventor, "_eop_snapshot", lambda app: next(snapshots))
    result = cad_inventor.inventor_run_com("raise RuntimeError('nope')", access_mode="write_directly", cad_mode=True)
    assert result["ok"] is False and "RuntimeError: nope" in result["error"]
    assert result["eop_moved"] is True


# --- Headless inspection ---------------------------------------------------------------------------------------------


def make_part(path="C:\\SY\\Keel.ipt", parameters=(), refs=()):
    parameters = [(p + (False,))[:3] if len(p) == 2 else p for p in parameters]

    def param(name, expression, key=False):
        return SimpleNamespace(Name=name, Expression=expression, Value=1.5, Units="mm", Comments="why", IsKey=key)

    summary = [SimpleNamespace(Name="Title", Value="Keel"), SimpleNamespace(Name="Author", Value="JR")]

    class PropertySet(list):
        DisplayName = "Inventor Summary Information"

    return Doc(
        path,
        12290,
        PropertySets=[PropertySet(summary)],
        ComponentDefinition=SimpleNamespace(
            Parameters=SimpleNamespace(
                ModelParameters=[param(n, e, k) for n, e, k in parameters],
                UserParameters=[param("JR-Length", "2 m")],
            )
        ),
        ReferencedFileDescriptors=[SimpleNamespace(FullFileName=r) for r in refs],
    )


def fake_apprentice(monkeypatch, docs_by_path):
    opened = []

    class Server:
        def Open(self, path):
            opened.append(path)
            if path not in docs_by_path:
                raise RuntimeError("cannot open")
            return docs_by_path[path]

    closed = []

    @contextlib.contextmanager
    def apprentice():
        yield Server()
        closed.append(True)

    monkeypatch.setattr(cad_inventor, "_apprentice", apprentice)
    return SimpleNamespace(opened=opened, closed=closed)


@pytest.fixture
def cad_files(tmp_path):
    folder = tmp_path / "SY"
    folder.mkdir()
    files = {}
    for name in ("Keel.ipt", "Rudder.ipt", "Deck.iam", "Sheet.idw", "notes.txt"):
        (folder / name).write_bytes(b"x")
        files[name] = str(folder / name)
    return files


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path / "data", vault_local_root=tmp_path / "CAD")


def test_inspect_reads_parameters_properties_and_references(monkeypatch, cad_files, settings):
    keel = make_part(cad_files["Keel.ipt"], [("d0", "10 mm", True)], refs=[cad_files["Rudder.ipt"], "C:\\x\\image.png"])
    session = fake_apprentice(monkeypatch, {cad_files["Keel.ipt"]: keel})

    info = cad_inventor.cad_inspect_file(cad_files["Keel.ipt"], settings=settings)

    assert info["document_type"] == "part"
    assert info["iproperties"] == {"Inventor Summary Information": {"Title": "Keel", "Author": "JR"}}
    assert info["parameters"][0] == {
        "name": "d0", "kind": "model", "expression": "10 mm", "value": 1.5, "units": "mm", "comment": "why", "key": True,
    }
    assert info["parameters"][1]["name"] == "JR-Length" and info["parameters"][1]["kind"] == "user"
    assert info["references"] == [cad_files["Rudder.ipt"], "C:\\x\\image.png"]
    assert "assembly_tree" not in info and keel.closed and session.closed == [True]  # closed cleanly


def test_inspect_can_skip_parameters_and_references(monkeypatch, cad_files, settings):
    fake_apprentice(monkeypatch, {cad_files["Keel.ipt"]: make_part(cad_files["Keel.ipt"])})
    info = cad_inventor.cad_inspect_file(cad_files["Keel.ipt"], include_parameters=False, include_references=False, settings=settings)
    assert "parameters" not in info and "references" not in info


def test_inspect_reads_assembly_tree_and_drawing_sheets(monkeypatch, cad_files, settings):
    leaf = SimpleNamespace(Name="Keel:1", ReferencedDocumentDescriptor=SimpleNamespace(FullDocumentName="Keel.ipt"), SubOccurrences=[])
    sub = SimpleNamespace(Name="Hull:1", ReferencedDocumentDescriptor=SimpleNamespace(FullDocumentName="Hull.iam"), SubOccurrences=[leaf])
    assembly = Doc(
        cad_files["Deck.iam"], 12291, PropertySets=[], ReferencedFileDescriptors=[],
        ComponentDefinition=SimpleNamespace(Parameters=None, Occurrences=[sub]),
    )
    drawing = Doc(cad_files["Sheet.idw"], 12292, PropertySets=[], ReferencedFileDescriptors=[],
                  Sheets=[SimpleNamespace(Name="Sheet:1", Size=9993)])
    fake_apprentice(monkeypatch, {cad_files["Deck.iam"]: assembly, cad_files["Sheet.idw"]: drawing})

    tree = cad_inventor.cad_inspect_file(cad_files["Deck.iam"], settings=settings)["assembly_tree"]
    assert tree == [{"name": "Hull:1", "file": "Hull.iam", "children": [{"name": "Keel:1", "file": "Keel.ipt"}]}]
    sheets = cad_inventor.cad_inspect_file(cad_files["Sheet.idw"], settings=settings)
    assert sheets["document_type"] == "drawing" and sheets["drawing_sheets"] == [{"name": "Sheet:1", "size": "9993"}]


def test_inspect_rejects_bad_paths_and_unopenable_files(monkeypatch, cad_files, settings):
    fake_apprentice(monkeypatch, {})
    with pytest.raises(cad_inventor.CadError, match="not an Inventor file"):
        cad_inventor.cad_inspect_file(cad_files["notes.txt"], settings=settings)
    with pytest.raises(cad_inventor.CadError, match="No such file"):
        cad_inventor.cad_inspect_file(cad_files["Keel.ipt"] + ".missing", settings=settings)
    with pytest.raises(cad_inventor.CadError, match="Could not open"):
        cad_inventor.cad_inspect_file(cad_files["Keel.ipt"], settings=settings)


def test_inspect_resolves_vault_paths_through_the_read_only_fetch(monkeypatch, cad_files, settings):
    import cad_vault

    fetched = []
    monkeypatch.setattr(cad_vault, "fetch_readonly", lambda path, s=None, use_vault=True: fetched.append(path) or __import__("pathlib").Path(cad_files["Keel.ipt"]))
    fake_apprentice(monkeypatch, {cad_files["Keel.ipt"]: make_part(cad_files["Keel.ipt"])})
    cad_inventor.cad_inspect_file("$/Projects/P5002/Keel.ipt", settings=settings)
    assert fetched == ["$/Projects/P5002/Keel.ipt"]


def test_child_paths_keep_only_cad_files(monkeypatch, cad_files, settings):
    deck = Doc(cad_files["Deck.iam"], 12291, PropertySets=[], ComponentDefinition=SimpleNamespace(Parameters=None, Occurrences=[]),
               ReferencedFileDescriptors=[SimpleNamespace(FullFileName=n) for n in ("a.ipt", "b.iam", "c.png")])
    fake_apprentice(monkeypatch, {cad_files["Deck.iam"]: deck})
    assert cad_inventor.get_cad_child_paths(cad_files["Deck.iam"]) == ["a.ipt", "b.iam"]
    assert cad_inventor.get_cad_child_paths(cad_files["Keel.ipt"]) == []  # can't be opened


def test_compare_designs_summarises_patterns(monkeypatch, cad_files, settings):
    keel = make_part(cad_files["Keel.ipt"], [("d0", "10 mm", True), ("Thickness", "8 mm")], refs=["x.ipt"])
    rudder = make_part(cad_files["Rudder.ipt"], [("d0", "12 mm"), ("Chord", "200 mm")], refs=["y.ipt"])
    fake_apprentice(monkeypatch, {cad_files["Keel.ipt"]: keel, cad_files["Rudder.ipt"]: rudder})

    result = cad_inventor.cad_compare_designs([cad_files["Keel.ipt"], cad_files["Rudder.ipt"], cad_files["Sheet.idw"]], settings=settings)

    assert result["files"] == 2 and len(result["failures"]) == 1
    assert result["document_types"] == {"part": 2}
    shared = {p["name"]: p for p in result["common_parameters"]}
    assert set(shared) == {"d0", "JR-Length"}
    assert shared["d0"]["key"] is True and shared["d0"]["varies"] is True and shared["d0"]["expressions"] == ["10 mm", "12 mm"]
    assert shared["JR-Length"]["varies"] is False
    assert "Title" in result["common_iproperties"]
    assert result["reference_types"] == {".ipt": 2}


def test_compare_designs_needs_two_to_fifteen_files(cad_files):
    with pytest.raises(cad_inventor.CadError):
        cad_inventor.cad_compare_designs([cad_files["Keel.ipt"]])
    with pytest.raises(cad_inventor.CadError):
        cad_inventor.cad_compare_designs([cad_files["Keel.ipt"]] * 16)


def test_status_reports_the_active_project_folder(monkeypatch):
    session = fake_session(monkeypatch, [Doc("C:\CAD\Keel.ipt", 12290)])
    modal(monkeypatch)
    assert cad_inventor.inventor_status()["active_project_folder"] is None  # no active project

    project = SimpleNamespace(WorkspacePath="C:\CAD\Work", FullFileName="C:\CAD\Other\p.ipj")
    session.app.DesignProjectManager = SimpleNamespace(ActiveDesignProject=project)
    assert cad_inventor.inventor_status()["active_project_folder"] == "C:\CAD\Work"

    project.WorkspacePath = ""
    assert cad_inventor.inventor_status()["active_project_folder"] == "C:\CAD\Other"
