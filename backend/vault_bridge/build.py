"""Build the Vault bridge: `bin/VaultBridge.exe` and `bin/CopilotInventorAddin.dll` (C# 5, .NET Framework csc).

Run `python backend/vault_bridge/build.py`; `cad_vault` also builds on demand. Idempotent: an output newer than all
sources is left alone, and a DLL Inventor has loaded (locked) is skipped with a note rather than failing.
"""

import argparse
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
BIN_DIR = HERE / "bin"
CSC = Path(r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe")
EXE = BIN_DIR / "VaultBridge.exe"
DLL = BIN_DIR / "CopilotInventorAddin.dll"


class BuildError(Exception):
    pass


def _refs(client_dir: Path, inventor_bin: Path, names: tuple[str, ...], *, interop: bool) -> list[str]:
    refs = [f"/r:{client_dir / name}" for name in names]
    refs += ["/r:System.Web.Extensions.dll", "/r:System.Core.dll"]
    if interop:
        refs.append(f"/r:{inventor_bin / 'Autodesk.Inventor.Interop.dll'}")
    return refs


_VDF = (
    "Autodesk.DataManagement.Client.Framework.Vault.dll",
    "Autodesk.DataManagement.Client.Framework.dll",
    "Autodesk.Connectivity.WebServices.dll",
    "Autodesk.Connectivity.Extensibility.Framework.dll",
)


def _up_to_date(target: Path, sources: list[Path]) -> bool:
    return target.is_file() and all(target.stat().st_mtime >= s.stat().st_mtime for s in sources)


def _compile(target: Path, args: list[str], sources: list[Path], *, force: bool) -> str:
    if not force and _up_to_date(target, sources):
        return "up to date"
    BIN_DIR.mkdir(parents=True, exist_ok=True)
    cmd = [str(CSC), "/nologo", "/platform:x64", "/langversion:5", "/optimize+", f"/out:{target}", *args, *map(str, sources)]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=180, cwd=HERE)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise BuildError(f"csc could not run: {exc}") from exc
    if result.returncode != 0:
        if target.is_file() and "being used by another process" in (result.stdout + result.stderr):
            return "locked (Inventor has it loaded); restart Inventor to pick up changes"
        raise BuildError((result.stdout + result.stderr).strip()[-4000:])
    return "built"


def build(
    client_dir: Path | str = r"C:\Program Files\Autodesk\Vault Client 2025\Explorer",
    inventor_bin: Path | str = r"C:\Program Files\Autodesk\Inventor 2025\Bin",
    *,
    force: bool = False,
) -> dict[str, str]:
    """Compile both outputs; returns {file name: outcome}. Raises BuildError."""
    if not CSC.is_file():
        raise BuildError(f"csc.exe not found at {CSC}")
    client_dir, inventor_bin = Path(client_dir), Path(inventor_bin)
    if not (client_dir / _VDF[0]).is_file():
        raise BuildError(f"Vault client libraries not found in {client_dir}")
    out = {}
    out[EXE.name] = _compile(
        EXE, ["/target:exe", *_refs(client_dir, inventor_bin, _VDF, interop=False)],
        [HERE / "VaultCore.cs", HERE / "VaultBridge.cs"], force=force,
    )
    out[DLL.name] = _compile(
        DLL, ["/target:library", *_refs(client_dir, inventor_bin, _VDF, interop=True)],
        [HERE / "VaultCore.cs", HERE / "CopilotInventorAddin.cs"], force=force,
    )
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    try:
        for name, outcome in build(force=args.force).items():
            print(f"{name}: {outcome}")
    except BuildError as exc:
        print(f"Build failed:\n{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
