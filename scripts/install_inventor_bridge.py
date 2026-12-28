"""Install the Daily Copilot Inventor 2025 add-in (shares Inventor's Vault sign-in with the Co-pilot).

    python scripts/install_inventor_bridge.py [--no-build]

Builds `backend/vault_bridge/bin/CopilotInventorAddin.dll` (unless --no-build) and writes
`%APPDATA%\\Autodesk\\Inventor 2025\\Addins\\DailyCopilot.VaultBridge.addin`. The add-in has no ribbon buttons. Restart
Inventor once afterwards if it was already open.
"""

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
sys.path.insert(0, str(BACKEND))

ADDIN_NAME = "DailyCopilot.VaultBridge.addin"
ADDIN_GUID = "{D4C11E70-8F3B-4A2E-9E61-7C9B42F0A210}"

ADDIN_TEMPLATE = """<?xml version="1.0" encoding="utf-8"?>
<Addin Type="Standard">
  <ClassId>{guid}</ClassId>
  <ClientId>{guid}</ClientId>
  <DisplayName>Daily Copilot Vault Bridge</DisplayName>
  <Description>Lets Daily Copilot reuse Inventor's Vault sign-in. Adds no ribbon buttons.</Description>
  <Assembly>{assembly}</Assembly>
  <LoadOnStartUp>1</LoadOnStartUp>
  <UserUnloadable>1</UserUnloadable>
  <Hidden>0</Hidden>
  <SupportedSoftwareVersionGreaterThan>28..</SupportedSoftwareVersionGreaterThan>
  <DataVersion>1</DataVersion>
  <UserInterfaceVersion>1</UserInterfaceVersion>
</Addin>
"""


def addin_dir() -> Path:
    appdata = os.environ.get("APPDATA")
    if not appdata:
        raise RuntimeError("%APPDATA% is not set")
    return Path(appdata) / "Autodesk" / "Inventor 2025" / "Addins"


def addin_path() -> Path:
    return addin_dir() / ADDIN_NAME


def render_addin(assembly: Path) -> str:
    return ADDIN_TEMPLATE.format(guid=ADDIN_GUID, assembly=assembly)


def install_addin(assembly: Path | None = None, target_dir: Path | None = None) -> Path:
    """Write the `.addin` manifest pointing at `CopilotInventorAddin.dll`; returns its path."""
    from vault_bridge import build

    assembly = Path(assembly or build.DLL)
    folder = Path(target_dir) if target_dir is not None else addin_dir()
    folder.mkdir(parents=True, exist_ok=True)
    manifest = folder / ADDIN_NAME
    manifest.write_text(render_addin(assembly), encoding="utf-8")
    return manifest


def is_installed() -> bool:
    try:
        return addin_path().is_file()
    except RuntimeError:
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--no-build", action="store_true", help="skip compiling the bridge")
    args = parser.parse_args()
    from config import get_settings
    from vault_bridge import build

    if not args.no_build:
        settings = get_settings()
        try:
            for name, outcome in build.build(settings.vault_client_dir, settings.inventor_bin_dir).items():
                print(f"{name}: {outcome}")
        except build.BuildError as exc:
            print(f"Build failed:\n{exc}", file=sys.stderr)
            return 1
    print(f"Wrote {install_addin()}")
    print("Restart Inventor 2025 once if it was already open.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
