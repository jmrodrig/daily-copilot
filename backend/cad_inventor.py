"""Inventor 2025 access for CAD mode: a headless inspector (ApprenticeServer) and guarded live COM tools.

Headless (never opens Inventor's UI, never touches a running session):
- `cad_inspect_file`: a part, assembly or drawing's iProperties, parameters, references, assembly tree and sheets.
- `cad_compare_designs`: several files side by side, summarised for rule mining.

Live (the running `Inventor.Application`; never starts a new instance):
- `inventor_status`, `inventor_inspect_live_features`, `inventor_capture_view` (read the session),
- `inventor_run_com` (runs a script: `write_directly` + CAD mode only, after `validate_inventor_script`).

Every COM call runs between `pythoncom.CoInitialize()` / `CoUninitialize()` (FastAPI worker threads have no apartment
of their own). Before touching any COM property of the live session, `modal_dialog_blocking` checks with plain Win32
calls whether Inventor is waiting on a modal dialog (a COM call would hang until it is dismissed).
"""

import contextlib
import hashlib
import io
import re
import subprocess
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import file_layer
import spaces
from config import Settings, get_settings

CAD_SUFFIXES = {".ipt", ".iam", ".idw", ".dwg", ".ipn"}
DOC_TYPES = {12290: "part", 12291: "assembly", 12292: "drawing", 12293: "presentation"}
HEALTH_FAILED = 11783
HEALTH_BELOW_STOP = 11785
MAX_TREE_NODES = 400
MAX_PARAMETERS = 500
MAX_COMPARE_FILES = 15
RUN_COM_LIMIT = 20_000  # characters of script output returned


class CadError(Exception):
    """A CAD tool failed; the message goes back to the model so it can recover."""


def _import_com() -> tuple[Any, Any]:
    try:
        import pythoncom
        import win32com.client
    except ImportError as exc:  # not on Windows / pywin32 missing
        raise CadError("pywin32 is not installed: Inventor can't be reached from this machine") from exc
    return pythoncom, win32com.client


@contextlib.contextmanager
def com_apartment() -> Iterator[tuple[Any, Any]]:
    """`CoInitialize` around a block of COM calls; yields (pythoncom, win32com.client)."""
    pythoncom, client = _import_com()
    pythoncom.CoInitialize()
    try:
        yield pythoncom, client
    finally:
        pythoncom.CoUninitialize()


def _safe(fn: Any, default: Any = None) -> Any:
    """`fn()`, or `default` if COM refuses (many Inventor properties raise on objects they don't apply to)."""
    try:
        return fn()
    except Exception:  # noqa: BLE001 - COM errors are pywintypes.com_error and friends
        return default


def doc_kind(path: str | Path) -> str:
    return {".ipt": "part", ".iam": "assembly", ".idw": "drawing", ".dwg": "drawing", ".ipn": "presentation"}.get(
        Path(path).suffix.lower(), "other"
    )


# --- Modal dialog check (plain Win32, no COM) -----------------------------------


def _inventor_window_states() -> list[dict[str, Any]]:
    """The visible top-level windows of the running Inventor process: title, enabled flag, owner popup title."""
    import ctypes
    from ctypes import wintypes

    user32, kernel32 = ctypes.windll.user32, ctypes.windll.kernel32
    states: list[dict[str, Any]] = []

    def image_name(pid: int) -> str:
        handle = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return ""
        try:
            buf = ctypes.create_unicode_buffer(1024)
            size = wintypes.DWORD(len(buf))
            if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
                return buf.value
            return ""
        finally:
            kernel32.CloseHandle(handle)

    def title(hwnd: int) -> str:
        buf = ctypes.create_unicode_buffer(512)
        user32.GetWindowTextW(hwnd, buf, len(buf))
        return buf.value

    enum_proc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)

    def visit(hwnd: int, _lparam: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not image_name(pid.value).lower().endswith("inventor.exe"):
            return True
        popup = user32.GetLastActivePopup(hwnd)
        states.append(
            {
                "title": title(hwnd),
                "enabled": bool(user32.IsWindowEnabled(hwnd)),
                "popup_title": title(popup) if popup and popup != hwnd else "",
            }
        )
        return True

    user32.EnumWindows(enum_proc(visit), 0)
    return states


def modal_dialog_blocking() -> dict[str, Any]:
    """Whether Inventor is running and stuck behind a modal dialog: its main window is disabled while a popup of the
    process is open. Uses only Win32 calls, so it never hangs. {running, blocking, dialog}."""
    try:
        states = _inventor_window_states()
    except Exception:  # noqa: BLE001 - not Windows, or ctypes refused
        return {"running": None, "blocking": False, "dialog": None}
    if not states:
        return {"running": False, "blocking": False, "dialog": None}
    main = [s for s in states if "Autodesk Inventor" in s["title"]]
    for state in main or states:
        if not state["enabled"]:
            return {"running": True, "blocking": True, "dialog": state["popup_title"] or "a modal dialog"}
    return {"running": True, "blocking": False, "dialog": None}


def _live_app(client: Any) -> Any:
    """The running Inventor session. Never starts one."""
    try:
        return client.GetActiveObject("Inventor.Application")
    except Exception as exc:  # noqa: BLE001
        raise CadError("Inventor is not running (open Inventor 2025 first; the Co-pilot never starts it)") from exc


def _blocked_error(modal: dict[str, Any]) -> dict[str, Any]:
    return {
        "ok": False,
        "modal_dialog_blocking": True,
        "error": f"Inventor is waiting on a dialog ({modal['dialog']}). Close it in Inventor and ask again.",
    }


# --- Live session -----------------------------------------------------------------


def _documents(app: Any) -> list[dict[str, Any]]:
    docs = []
    visible = _safe(lambda: list(app.Documents.VisibleDocuments), []) or []
    active = _safe(lambda: app.ActiveDocument.FullFileName)
    for doc in visible:
        docs.append(
            {
                "path": _safe(lambda d=doc: d.FullFileName, ""),
                "name": _safe(lambda d=doc: d.DisplayName, ""),
                "type": DOC_TYPES.get(_safe(lambda d=doc: int(d.DocumentType)), "other"),
                "dirty": bool(_safe(lambda d=doc: d.Dirty, False)),
                "read_only": bool(_safe(lambda d=doc: d.ReadOnly, False)),
                "active": _safe(lambda d=doc: d.FullFileName) == active,
            }
        )
    return docs


def inventor_status() -> dict[str, Any]:
    """Whether Inventor is running, and its open visible documents with `dirty` / `read_only` state."""
    modal = modal_dialog_blocking()
    if modal["running"] is False:
        return {"ok": True, "running": False, "documents": []}
    if modal["blocking"]:
        return {**_blocked_error(modal), "running": True}
    with com_apartment() as (_pythoncom, client):
        try:
            app = _live_app(client)
        except CadError:
            return {"ok": True, "running": False, "documents": []}
        return {
            "ok": True,
            "running": True,
            "modal_dialog_blocking": False,
            "version": _safe(lambda: app.SoftwareVersion.DisplayVersion),
            "active_project_folder": _active_project_folder(app),
            "documents": _documents(app),
        }


def _active_project_folder(app: Any) -> str | None:
    """The workspace folder of Inventor's active project (`DesignProjectManager.ActiveDesignProject`), if any."""
    project = _safe(lambda: app.DesignProjectManager.ActiveDesignProject)
    if project is None:
        return None
    folder = _safe(lambda: project.WorkspacePath)
    if not folder:
        project_file = _safe(lambda: project.FullFileName)
        folder = str(Path(project_file).parent) if project_file else None
    return str(folder) if folder else None


def get_dirty_open_documents() -> list[str]:
    """Paths of the open Inventor documents with unsaved edits; [] when Inventor isn't running (or is blocked: the
    caller then can't tell, see `dirty_check_available`)."""
    status = inventor_status()
    return [d["path"] for d in status.get("documents", []) if d["dirty"]]


def dirty_check_available() -> bool:
    status = inventor_status()
    return bool(status.get("ok")) and not status.get("modal_dialog_blocking")


def _active_doc(app: Any, doc_path: str | None) -> Any:
    if doc_path:
        wanted = str(Path(doc_path)).lower()
        for doc in _safe(lambda: list(app.Documents.VisibleDocuments), []) or []:
            if str(_safe(lambda d=doc: d.FullFileName, "")).lower() == wanted:
                return doc
        raise CadError(f"{doc_path} is not open in Inventor")
    doc = _safe(lambda: app.ActiveDocument)
    if doc is None:
        raise CadError("No document is open in Inventor")
    return doc


def _feature_row(feature: Any) -> dict[str, Any]:
    health = _safe(lambda: int(feature.HealthStatus))
    row = {
        "name": _safe(lambda: feature.Name, ""),
        "type": _safe(lambda: type(feature).__name__, ""),
        "health": health,
        "suppressed": bool(_safe(lambda: feature.Suppressed, False)),
    }
    if health == HEALTH_BELOW_STOP:
        row["state"] = "below_end_of_part"
    elif health == HEALTH_FAILED:
        # Don't touch `.Definition` of a failed feature: it can raise or hang the session.
        row["state"] = "failed"
    else:
        row["state"] = "ok"
        label = re.sub(r"\s", "", f"{_safe(lambda: feature.Type, '')}{row['name']}").lower()
        if "replaceface" in label:
            # Only the count: iterating NewFaces has crashed Inventor.
            row["new_faces_count"] = _safe(lambda: feature.Definition.NewFaces.Count)
    return row


def _inspect_part_features(doc: Any) -> dict[str, Any]:
    compdef = doc.ComponentDefinition
    features = [_feature_row(f) for f in _safe(lambda: list(compdef.Features), []) or []]
    below = [f["name"] for f in features if f["state"] == "below_end_of_part"]
    failed = [f["name"] for f in features if f["state"] == "failed"]
    return {
        "features": features,
        "end_of_part": {"at_bottom": not below, "first_below_stop": below[0] if below else None, "below_count": len(below)},
        "failed_features": failed,
        "sketches": [_safe(lambda s=s: s.Name, "") for s in _safe(lambda: list(compdef.Sketches), []) or []],
        "work_planes": [_safe(lambda w=w: w.Name, "") for w in _safe(lambda: list(compdef.WorkPlanes), []) or []],
        "derived_links": [
            _safe(lambda d=d: d.Name, "")
            for d in _safe(lambda: list(compdef.ReferenceComponents.DerivedPartComponents), []) or []
        ],
    }


def inventor_inspect_live_features(doc_path: str | None = None) -> dict[str, Any]:
    """Feature health, end-of-part position, sketches, work planes and derived links of an open part (the active
    document unless `doc_path`). Read only."""
    modal = modal_dialog_blocking()
    if modal["blocking"]:
        return _blocked_error(modal)
    if modal["running"] is False:
        raise CadError("Inventor is not running")
    with com_apartment() as (_pythoncom, client):
        doc = _active_doc(_live_app(client), doc_path)
        kind = DOC_TYPES.get(_safe(lambda: int(doc.DocumentType)), "other")
        result: dict[str, Any] = {
            "ok": True,
            "modal_dialog_blocking": False,
            "path": _safe(lambda: doc.FullFileName, ""),
            "document_type": kind,
            "dirty": bool(_safe(lambda: doc.Dirty, False)),
        }
        if kind == "part":
            result.update(_inspect_part_features(doc))
        elif kind == "assembly":
            result["occurrence_count"] = _safe(lambda: doc.ComponentDefinition.Occurrences.Count)
        return result


def inventor_capture_view(space_id: int, width: int = 1600, height: int = 1000) -> dict[str, Any]:
    """Save Inventor's active view as an image in the space's `.assets/`; {url, asset_name, markdown_image,
    active_document}."""
    modal = modal_dialog_blocking()
    if modal["blocking"]:
        return _blocked_error(modal)
    if modal["running"] is False:
        raise CadError("Inventor is not running")
    width, height = max(200, min(int(width), 4000)), max(200, min(int(height), 4000))
    import tempfile

    with com_apartment() as (_pythoncom, client):
        app = _live_app(client)
        active = _safe(lambda: app.ActiveDocument.FullFileName, "")
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "inventor_view.png"
            try:
                app.ActiveView.SaveAsBitmap(str(target), width, height)
            except Exception as exc:  # noqa: BLE001
                raise CadError(f"Inventor could not capture the active view: {exc}") from exc
            if not target.is_file():
                raise CadError("Inventor did not write the view image")
            data = target.read_bytes()
    name = file_layer.save_asset(data, "image/png", "inventor_view.png", notes_dir=spaces.content_dir(space_id))
    url = f"/api/notes/image/{name}?space_id={space_id}"
    return {
        "ok": True,
        "url": url,
        "asset_name": name,
        "markdown_image": f"![Inventor view]({url})",
        "active_document": active,
    }


# --- Guarded script execution -------------------------------------------------------

_BLOCKED_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (
        re.compile(r"SetEndOfPartToTopOrBottom\s*\(\s*(False|\$false|0)\s*\)", re.I),
        "SetEndOfPartToTopOrBottom(False) moves the end-of-part marker to the top and would roll the model back",
    ),
    (
        re.compile(r"NewFaces\s*(\.\s*Item\b|\()|NewFaces\s*\[|\bin\s+[\w.()]*NewFaces\b|foreach\s*\(.*NewFaces", re.I),
        "NewFaces must not be indexed or iterated (only .Count is safe); it has crashed Inventor",
    ),
    (
        re.compile(r"ReplaceFace\w*[^\n]*\.Definition\s*=(?!=)|\breplace\w*\s*\.\s*Definition\s*=(?!=)", re.I),
        "assigning a ReplaceFace feature's Definition is blocked",
    ),
    (
        re.compile(r"\b(CheckinFile|CheckInFile|VaultCheckin|Vault\.CheckIn)\b", re.I),
        "Vault check-in is never done from a script: use vault_propose_checkin so the user approves it",
    ),
]


def validate_inventor_script(script: str) -> list[str]:
    """The reasons `script` must not run (empty when it may)."""
    return [reason for pattern, reason in _BLOCKED_PATTERNS if pattern.search(script)]


def _eop_snapshot(app: Any) -> dict[str, Any] | None:
    doc = _safe(lambda: app.ActiveDocument)
    if doc is None or DOC_TYPES.get(_safe(lambda: int(doc.DocumentType))) != "part":
        return None
    part = _inspect_part_features(doc)
    return {"document": _safe(lambda: doc.FullFileName, ""), **part["end_of_part"], "failed": part["failed_features"]}


def _dirty_paths(app: Any) -> list[str]:
    return [d["path"] for d in _documents(app) if d["dirty"]]


def inventor_run_com(
    script: str, language: str = "python", timeout_seconds: int = 120, *, access_mode: str = "", cad_mode: bool = False
) -> dict[str, Any]:
    """Run a script against the live Inventor session. `write_directly` + CAD mode only. Python scripts get `app`
    (Inventor.Application) and `Inventor` (the client module); `powershell` scripts run in a subprocess. Reports the
    dirty documents and end-of-part position before and after."""
    if not cad_mode or access_mode != "write_directly":
        raise CadError("inventor_run_com needs CAD mode with the WRITE DIRECTLY access mode")
    language = (language or "python").lower()
    if language not in ("python", "powershell"):
        raise CadError("language must be `python` or `powershell`")
    problems = validate_inventor_script(script)
    if problems:
        raise CadError("Script refused: " + "; ".join(problems))
    timeout_seconds = max(1, min(int(timeout_seconds), 600))
    modal = modal_dialog_blocking()
    if modal["blocking"]:
        return _blocked_error(modal)
    if modal["running"] is False:
        raise CadError("Inventor is not running")

    with com_apartment() as (_pythoncom, client):
        app = _live_app(client)
        dirty_before, eop_before = _dirty_paths(app), _eop_snapshot(app)
    output, error = "", None
    if language == "powershell":
        try:
            proc = subprocess.run(
                ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                capture_output=True, text=True, timeout=timeout_seconds, encoding="utf-8", errors="replace",
            )
            output, error = proc.stdout, (proc.stderr.strip() or None) if proc.returncode else None
        except subprocess.TimeoutExpired:
            error = f"Timed out after {timeout_seconds} seconds"
    else:
        output, error = _run_python(script, timeout_seconds)
    with com_apartment() as (_pythoncom, client):
        app = _live_app(client)
        dirty_after, eop_after = _dirty_paths(app), _eop_snapshot(app)
    return {
        "ok": error is None,
        "error": error,
        "output": output[:RUN_COM_LIMIT],
        "dirty_before": dirty_before,
        "dirty_after": dirty_after,
        "eop_before": eop_before,
        "eop_after": eop_after,
        "eop_moved": eop_before != eop_after,
    }


def _run_python(script: str, timeout_seconds: int) -> tuple[str, str | None]:
    result: dict[str, Any] = {"output": "", "error": None}

    def target() -> None:
        buffer = io.StringIO()
        try:
            with com_apartment() as (_pythoncom, client), contextlib.redirect_stdout(buffer):
                namespace = {"app": _live_app(client), "Inventor": client, "__name__": "__inventor_script__"}
                exec(compile(script, "<inventor_script>", "exec"), namespace)  # noqa: S102 - gated, validated above
        except Exception as exc:  # noqa: BLE001
            result["error"] = f"{type(exc).__name__}: {exc}"
        result["output"] = buffer.getvalue()

    thread = threading.Thread(target=target, daemon=True)
    thread.start()
    thread.join(timeout_seconds)
    if thread.is_alive():
        return result["output"], f"Timed out after {timeout_seconds} seconds (the script may still be running in Inventor)"
    return result["output"], result["error"]


# --- Headless inspection (ApprenticeServer) -------------------------------------------


def sha256_file(path: str | Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def resolve_cad_path(path: str, settings: Settings | None = None, use_vault: bool = True) -> Path:
    """A local file for `path`: a local path as is, or a Vault `$/...` path acquired read only into
    `<data_dir>/vault_cache/` (or found in the synced working folder)."""
    settings = settings or get_settings()
    if path.strip().startswith("$"):
        import cad_vault

        return cad_vault.fetch_readonly(path.strip(), settings, use_vault)
    local = Path(path.strip().strip('"'))
    if not local.is_file():
        raise CadError(f"No such file: {path}")
    return local


@contextlib.contextmanager
def _apprentice() -> Iterator[Any]:
    with com_apartment() as (_pythoncom, client):
        try:
            server = client.Dispatch("Inventor.ApprenticeServer")
        except Exception as exc:  # noqa: BLE001
            raise CadError(f"Inventor's ApprenticeServer isn't available: {exc}") from exc
        try:
            yield server
        finally:
            _safe(lambda: server.Close())


def _iproperties(doc: Any) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for prop_set in _safe(lambda: list(doc.PropertySets), []) or []:
        values = {}
        for prop in _safe(lambda p=prop_set: list(p), []) or []:
            name = _safe(lambda p=prop: p.Name)
            if name:
                value = _safe(lambda p=prop: p.Value)
                values[name] = value if isinstance(value, (str, int, float, bool, type(None))) else str(value)
        out[str(_safe(lambda p=prop_set: p.DisplayName, "Properties"))] = values
    return out


def _parameters(doc: Any) -> list[dict[str, Any]]:
    params = _safe(lambda: doc.ComponentDefinition.Parameters)
    rows: list[dict[str, Any]] = []
    if params is None:
        return rows
    for kind in ("ModelParameters", "UserParameters"):
        for p in _safe(lambda k=kind: list(getattr(params, k)), []) or []:
            if len(rows) >= MAX_PARAMETERS:
                return rows
            value = _safe(lambda p=p: p.Value)
            rows.append(
                {
                    "name": _safe(lambda p=p: p.Name, ""),
                    "kind": "user" if kind == "UserParameters" else "model",
                    "expression": _safe(lambda p=p: p.Expression, ""),
                    "value": value if isinstance(value, (str, int, float, bool, type(None))) else str(value),
                    "units": _safe(lambda p=p: p.Units, ""),
                    "comment": _safe(lambda p=p: p.Comments, ""),
                    "key": bool(_safe(lambda p=p: p.IsKey, False)),
                }
            )
    return rows


def _references(doc: Any) -> list[str]:
    return [
        str(_safe(lambda d=d: d.FullFileName, ""))
        for d in _safe(lambda: list(doc.ReferencedFileDescriptors), []) or []
    ]


def _assembly_tree(doc: Any) -> list[dict[str, Any]]:
    budget = [MAX_TREE_NODES]

    def walk(occurrences: Any, depth: int) -> list[dict[str, Any]]:
        nodes = []
        for occ in _safe(lambda: list(occurrences), []) or []:
            if budget[0] <= 0:
                break
            budget[0] -= 1
            node = {
                "name": _safe(lambda o=occ: o.Name, ""),
                "file": _safe(lambda o=occ: o.ReferencedDocumentDescriptor.FullDocumentName, ""),
            }
            subs = _safe(lambda o=occ: o.SubOccurrences)
            if subs is not None and depth < 6:
                children = walk(subs, depth + 1)
                if children:
                    node["children"] = children
            nodes.append(node)
        return nodes

    return walk(_safe(lambda: doc.ComponentDefinition.Occurrences), 0)


def _drawing_sheets(doc: Any) -> list[dict[str, Any]]:
    return [
        {"name": _safe(lambda s=s: s.Name, ""), "size": str(_safe(lambda s=s: s.Size, ""))}
        for s in _safe(lambda: list(doc.Sheets), []) or []
    ]


def cad_inspect_file(
    path: str,
    include_parameters: bool = True,
    include_bom: bool = True,
    include_references: bool = True,
    *,
    settings: Settings | None = None,
    use_vault: bool = True,
) -> dict[str, Any]:
    """Open a part, assembly or drawing headlessly (ApprenticeServer; local path or Vault `$/...`) and read its
    iProperties, parameters, references, assembly tree and drawing sheets. Never opens it in Inventor's UI."""
    local = resolve_cad_path(path, settings, use_vault)
    if local.suffix.lower() not in CAD_SUFFIXES:
        raise CadError(f"{local.name} is not an Inventor file ({', '.join(sorted(CAD_SUFFIXES))})")
    with _apprentice() as server:
        try:
            doc = server.Open(str(local))
        except Exception as exc:  # noqa: BLE001
            raise CadError(f"Could not open {local.name}: {exc}") from exc
        try:
            kind = DOC_TYPES.get(_safe(lambda: int(doc.DocumentType)), doc_kind(local))
            result: dict[str, Any] = {
                "ok": True,
                "path": path,
                "local_path": str(local),
                "document_type": kind,
                "iproperties": _iproperties(doc),
            }
            if include_parameters and kind in ("part", "assembly"):
                result["parameters"] = _parameters(doc)
            if include_references:
                result["references"] = _references(doc)
            if include_bom and kind == "assembly":
                result["assembly_tree"] = _assembly_tree(doc)
            if kind == "drawing":
                result["drawing_sheets"] = _drawing_sheets(doc)
            return result
        finally:
            _safe(lambda: doc.Close())


def get_cad_child_paths(path: str | Path) -> list[str]:
    """Absolute paths of the Inventor files `path` references (children), via ApprenticeServer; [] for a file that
    can't be opened headlessly."""
    try:
        info = cad_inspect_file(str(path), include_parameters=False, include_bom=False, include_references=True)
    except CadError:
        return []
    return [r for r in info.get("references", []) if Path(r).suffix.lower() in CAD_SUFFIXES]


def cad_compare_designs(paths: list[str], *, settings: Settings | None = None, use_vault: bool = True) -> dict[str, Any]:
    """Inspect 2-15 CAD files and summarise what they share and where they differ (for rule mining)."""
    if not isinstance(paths, list) or not 2 <= len(paths) <= MAX_COMPARE_FILES:
        raise CadError(f"Give between 2 and {MAX_COMPARE_FILES} files to compare")
    inspected, failures = [], []
    for path in paths:
        try:
            inspected.append(cad_inspect_file(path, include_bom=False, settings=settings, use_vault=use_vault))
        except CadError as exc:
            failures.append({"path": path, "error": str(exc)})
    return {"ok": True, "files": len(inspected), "failures": failures, **summarise_designs(inspected)}


def summarise_designs(inspected: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate pattern summary of inspected designs: types, parameter names in common (with the expressions they
    take), shared iProperty names, and referenced file types."""
    types: dict[str, int] = {}
    param_files: dict[str, int] = {}
    param_expressions: dict[str, set[str]] = {}
    param_key: dict[str, bool] = {}
    prop_files: dict[str, int] = {}
    ref_suffixes: dict[str, int] = {}
    for info in inspected:
        types[info["document_type"]] = types.get(info["document_type"], 0) + 1
        for name in {p["name"] for p in info.get("parameters", [])}:
            param_files[name] = param_files.get(name, 0) + 1
        for p in info.get("parameters", []):
            param_expressions.setdefault(p["name"], set()).add(str(p["expression"]))
            param_key[p["name"]] = param_key.get(p["name"], False) or p["key"]
        for prop_set in info.get("iproperties", {}).values():
            for name in prop_set:
                prop_files[name] = prop_files.get(name, 0) + 1
        for ref in info.get("references", []):
            suffix = Path(ref).suffix.lower()
            ref_suffixes[suffix] = ref_suffixes.get(suffix, 0) + 1
    common = sorted((n for n, c in param_files.items() if c >= 2), key=lambda n: (-param_files[n], n))
    return {
        "document_types": types,
        "common_parameters": [
            {
                "name": n,
                "files": param_files[n],
                "key": param_key[n],
                "expressions": sorted(param_expressions[n])[:5],
                "varies": len(param_expressions[n]) > 1,
            }
            for n in common
        ],
        "common_iproperties": sorted((n for n, c in prop_files.items() if c >= 2), key=lambda n: (-prop_files[n], n)),
        "reference_types": ref_suffixes,
    }
