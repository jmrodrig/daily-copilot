"""Refresh the Co-pilot chat's model list from what the Gemini API and the local Claude CLI offer now.

Writes `backend/data/models_catalog.json` (see `backend/model_catalog.py`), which the backend reads on every
request: no restart needed. Run from the repository root or from `backend/`:

    python scripts/refresh_models.py --dry-run     # preview
    python scripts/refresh_models.py               # update the catalog
    python scripts/refresh_models.py --reset       # back to the built-in models
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import agent  # noqa: E402
import model_catalog  # noqa: E402


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="refresh_models.py",
        description="Refresh the Co-pilot chat's Claude CLI and Gemini API models (no backend restart required).",
    )
    parser.add_argument("--dry-run", action="store_true", help="preview changes without writing models_catalog.json")
    only = parser.add_mutually_exclusive_group()
    only.add_argument("--gemini-only", action="store_true", help="refresh only the Gemini API models")
    only.add_argument("--claude-only", action="store_true", help="refresh only the Claude CLI models")
    parser.add_argument(
        "--no-probe", action="store_true", help="skip live Gemini endpoint probing and the Claude CLI sync/probe"
    )
    parser.add_argument("--force", action="store_true", help="force a Claude CLI catalog sync even if it is fresh")
    parser.add_argument(
        "--include-legacy",
        action="store_true",
        help="include older model generations (e.g. Gemini 3.x/2.5, Claude overflow models)",
    )
    parser.add_argument(
        "--include-credits", action="store_true", help="include Claude models billed via usage credits"
    )
    parser.add_argument(
        "--probe-timeout", type=float, default=15.0, metavar="SECONDS", help="timeout per Gemini probe (default 15)"
    )
    parser.add_argument(
        "--exclude", action="append", default=[], metavar="MODEL", help="exclude a bare model id (repeatable)"
    )
    parser.add_argument(
        "--reset", action="store_true", help="remove models_catalog.json and revert to the built-in defaults"
    )
    parser.add_argument("--json", action="store_true", help="print the raw JSON result")
    return parser


def _print_list(label: str, names: Sequence[str]) -> None:
    print(f"  {label}: {', '.join(names) if names else '(none)'}")


def _print_provider(title: str, info: dict[str, Any]) -> None:
    print(f"{title}:")
    if not info.get("refreshed"):
        print("  not refreshed (kept as is)")
        _print_list("Active", info.get("models", []))
        return
    print(f"  Source: {info.get('source') or '(none)'}")
    _print_list("Active", info.get("models", []))
    if info.get("overflow"):
        _print_list("Also routable (not in picker)", info["overflow"])
    _print_list("Added", info.get("added", []))
    _print_list("Removed", info.get("removed", []))
    skipped = info.get("skipped") or {}
    if skipped:
        print("  Skipped:")
        for name, reason in skipped.items():
            print(f"    - {name}: {reason}")
    for warning in info.get("warnings") or []:
        print(f"  Warning: {warning}")


def print_report(result: dict[str, Any]) -> None:
    _print_provider("Claude CLI models", result["claude"])
    print()
    _print_provider("Gemini API models", result["gemini"])
    print()
    _print_list("Picker", result.get("models", []))
    if result.get("dry_run"):
        print(f"Dry run: {result['catalog_path']} was not changed.")
    else:
        print(f"Catalog written: {result['catalog_path']}")
        print("No backend restart required.")


def _failed(info: dict[str, Any]) -> bool:
    """A requested provider that discovered nothing and said why."""
    return bool(info.get("refreshed")) and not info.get("source") and bool(info.get("warnings"))


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    if args.reset:
        path = model_catalog.catalog_path()
        removed = model_catalog.reset_catalog()
        if args.json:
            print(json.dumps({"reset": True, "removed": removed, "catalog_path": str(path)}, indent=2))
        elif removed:
            print(f"Removed {path}; the built-in models apply again. No backend restart required.")
        else:
            print(f"No catalog at {path}; the built-in models already apply.")
        return 0

    result = model_catalog.refresh_models(
        refresh_gemini=not args.claude_only,
        refresh_claude=not args.gemini_only,
        probe=not args.no_probe,
        force_claude_sync=args.force,
        include_legacy=args.include_legacy,
        include_credits=args.include_credits,
        probe_timeout=args.probe_timeout,
        exclude=args.exclude,
        dry_run=args.dry_run,
        default_claude_models=agent.CLAUDE_CLI_MODELS,
        default_gemini_models=agent.GEMINI_API_MODELS,
        retired_gemini_api=tuple(agent.RETIRED_GEMINI_API_MODELS),
    )
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print_report(result)

    requested = [info for info in (result["claude"], result["gemini"]) if info.get("refreshed")]
    return 1 if requested and all(_failed(info) for info in requested) else 0


if __name__ == "__main__":
    sys.exit(main())
