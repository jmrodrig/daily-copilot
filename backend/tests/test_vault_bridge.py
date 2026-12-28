import importlib.util
import re
import subprocess
import sys
from pathlib import Path

import pytest

from vault_bridge import build

BRIDGE_DIR = Path(build.__file__).resolve().parent
SOURCES = sorted(BRIDGE_DIR.glob("*.cs"))
INSTALLER = BRIDGE_DIR.parent.parent / "scripts" / "install_inventor_bridge.py"


def source(name):
    return (BRIDGE_DIR / name).read_text(encoding="utf-8")


def load_installer():
    spec = importlib.util.spec_from_file_location("install_inventor_bridge", INSTALLER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def strip_comments(text):
    text = re.sub(r"//[^\n]*", "", text)
    return re.sub(r"/\*.*?\*/", "", text, flags=re.S)


def strip_comments_and_strings(text):
    text = strip_comments(text)
    return re.sub(r'@"(?:[^"]|"")*"|"(?:\\.|[^"\\])*"', '""', text)


def test_the_expected_sources_exist():
    assert {p.name for p in SOURCES} == {"VaultCore.cs", "VaultBridge.cs", "CopilotInventorAddin.cs"}


@pytest.mark.parametrize("path", SOURCES, ids=lambda p: p.name)
def test_sources_use_only_csharp_5_syntax(path):
    code = strip_comments_and_strings(path.read_text(encoding="utf-8"))
    raw = strip_comments(path.read_text(encoding="utf-8"))
    assert not re.search(r'(?<![\w"])\$@?"', raw), "string interpolation is C# 6"
    assert not re.search(r"\w\?\.|\w\?\[", code), "null-conditional operators are C# 6"
    assert "nameof(" not in code
    assert not re.search(r"\{\s*get;\s*(private\s+)?set;\s*\}\s*=", code), "auto-property initialisers are C# 6"
    assert "=>" not in re.sub(r"\([^()]*\)\s*=>|\w+\s*=>", "", code), "expression-bodied members are C# 6"


def test_assembly_resolve_guards_against_stack_overflow():
    core = source("VaultCore.cs")
    assert 'EndsWith(".resources", StringComparison.OrdinalIgnoreCase)' in core
    assert "[ThreadStatic]" in core and "HashSet<string> resolving" in core
    assert "args.Name.Split(',')[0].Trim()" in core
    assert "COPILOT_VAULT_CLIENT_DIR" in core and "COPILOT_INVENTOR_BIN_DIR" in core
    assert "Assembly.LoadFrom" in core
    # the .resources check comes before anything is probed or loaded
    assert core.index('".resources"') < core.index("Assembly.LoadFrom")


def test_resolver_is_registered_before_vdf_types_are_touched():
    bridge, addin = source("VaultBridge.cs"), source("CopilotInventorAddin.cs")
    assert bridge.index("AssemblyResolver.Register()") < bridge.index("Run(json)")
    assert addin.index("AssemblyResolver.Register()") < addin.index("new BridgeAutomation()")
    assert "[MethodImpl(MethodImplOptions.NoInlining)]" in bridge and "[MethodImpl(MethodImplOptions.NoInlining)]" in addin
    assert "[MethodImpl(MethodImplOptions.NoInlining)]" in source("VaultCore.cs")


def test_acquire_readonly_never_requests_checkout():
    core = source("VaultCore.cs")
    body = strip_comments(core[core.index("AcquireReadonly(Connection conn"): core.index("private static Dictionary<string, object> Checkout(")])
    assert "AcquisitionOption.Checkout" not in body and "AcquisitionOption.Download" in body


def test_addin_has_the_planned_identity_and_no_ribbon():
    addin = source("CopilotInventorAddin.cs")
    assert 'Guid("D4C11E70-8F3B-4A2E-9E61-7C9B42F0A210")' in addin
    assert "ApplicationAddInServer" in addin and "ExecuteVaultJson" in addin and "ComVisible(true)" in addin
    assert "Ribbon" not in addin and "ButtonDefinition" not in addin
    assert "Connectivity.InventorAddin.EdmAddin.EdmSecurity" in addin and "VaultConnection" in addin
    assert '"inventor_addin"' in addin and 'not signed in' in addin
    assert 'Marshal.GetActiveObject("Inventor.Application")' in source("VaultBridge.cs")
    assert '"standalone_vdf"' in source("VaultBridge.cs") and "skip_inventor" in source("VaultBridge.cs")


@pytest.mark.skipif(not (build.CSC.is_file() and Path(r"C:\Program Files\Autodesk\Vault Client 2025\Explorer").is_dir()), reason="needs csc and Vault Client 2025")
def test_the_bridge_compiles_and_answers_without_a_login(tmp_path, monkeypatch):
    monkeypatch.setattr(build, "BIN_DIR", tmp_path / "bin")
    monkeypatch.setattr(build, "EXE", tmp_path / "bin" / "VaultBridge.exe")
    monkeypatch.setattr(build, "DLL", tmp_path / "bin" / "CopilotInventorAddin.dll")
    assert set(build.build().values()) == {"built"}
    assert set(build.build().values()) == {"up to date"}  # idempotent

    env = {k: v for k, v in __import__("os").environ.items() if not k.startswith("COPILOT_VAULT_")}
    proc = subprocess.run(
        [str(build.EXE)], input='{"op": "status", "skip_inventor": true}', capture_output=True, text=True, timeout=60, env=env
    )
    assert proc.returncode == 0
    assert '"not_connected":true' in proc.stdout.replace(" ", "")


def test_build_reports_a_missing_vault_client(tmp_path):
    with pytest.raises(build.BuildError, match="Vault client libraries"):
        build.build(tmp_path, tmp_path)


def test_installer_writes_the_addin_manifest(tmp_path):
    installer = load_installer()
    manifest = installer.install_addin(assembly=tmp_path / "CopilotInventorAddin.dll", target_dir=tmp_path / "Addins")
    assert manifest.name == "DailyCopilot.VaultBridge.addin"
    text = manifest.read_text(encoding="utf-8")
    assert "{D4C11E70-8F3B-4A2E-9E61-7C9B42F0A210}" in text and str(tmp_path / "CopilotInventorAddin.dll") in text
    assert "<LoadOnStartUp>1</LoadOnStartUp>" in text
    assert "Ribbon" not in text


def test_installer_targets_the_inventor_2025_addins_folder(monkeypatch, tmp_path):
    installer = load_installer()
    monkeypatch.setenv("APPDATA", str(tmp_path))
    assert installer.addin_path() == tmp_path / "Autodesk" / "Inventor 2025" / "Addins" / "DailyCopilot.VaultBridge.addin"
    assert installer.is_installed() is False
    installer.install_addin(assembly=tmp_path / "x.dll")
    assert installer.is_installed() is True
