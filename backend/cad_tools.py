"""The CAD-mode tool set: specs, mode filtering and dispatch, shared by the litellm tool loop (`agent`) and the stdio
MCP server the Claude CLI talks to (`cad_mcp`).

Which tools exist depends on the access mode:
- always (read): vault_status, vault_search, vault_list_folder, vault_file_details, vault_acquire_readonly,
  cad_inspect_file, cad_compare_designs, inventor_status, inventor_inspect_live_features, inventor_capture_view;
- ASK FIRST and WRITE DIRECTLY: propose_cad_rule (always an approval card), vault_propose_checkin (always an approval
  card; there is no tool that checks in by itself);
- WRITE DIRECTLY only: vault_checkout, vault_undo_checkout, inventor_run_com.

In *Inventor working folder mode* (the space's `use_vault` is off) Vault is never called: the vault_* read tools read
the working folder directly, and vault_checkout, vault_undo_checkout and vault_propose_checkin are not offered.
"""

import functools
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

import cad_inventor
import cad_rules
import cad_vault
import database
import spaces
from config import Settings, get_settings
from schemas import AccessMode, InventorVaultMcpSettings, ProposedEdit, ProposedVaultCheckin

VAULT_ONLY_TOOLS = frozenset({"vault_checkout", "vault_undo_checkout", "vault_propose_checkin"})

CAD_PROMPT_COMMANDS = ("/inventor", "/vault-learn", "/learn-cad")
_SAVED_CAD_PROMPT_RE = re.compile(
    r"^\s*(?:\[The user is looking at [^\]]*\]\s*)?(?:\[Saved prompt (/[a-z0-9_-]+)\]|(/[a-z0-9_-]+)(?=\s|$))",
    re.IGNORECASE,
)


class CadToolError(Exception):
    """A CAD tool call failed; the message goes back to the model."""


def wants_cad_mode(cad_mode: bool, last_user_text: str) -> bool:
    """CAD mode is on when asked for, or when the message starts with one of the CAD slash commands."""
    if cad_mode:
        return True
    match = _SAVED_CAD_PROMPT_RE.match(last_user_text or "")
    if not match:
        return False
    command = (match.group(1) or match.group(2) or "").lower()
    return command in CAD_PROMPT_COMMANDS


_VAULT_PATH = {"type": "string", "description": "Vault path like `$/Projects/P5002/Deck.iam`, or a local path under the working folder"}
_READ_TOOLS = {
    "vault_status": {
        "description": "Whether Autodesk Vault is reachable and how (Inventor's sign-in, a standalone login, or only the "
        "local synced working folder).",
        "parameters": {"type": "object", "properties": {}},
    },
    "vault_search": {
        "description": "Search Vault (or the local working folder when Vault is unreachable) for files by name.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Part of the file name, e.g. `Deck`"},
                "vault_folder": {"type": "string", "description": "Limit to a folder, e.g. `$/Projects/P5002`"},
                "extensions": {"type": "array", "items": {"type": "string"}, "description": "e.g. [`.ipt`, `.iam`, `.dwg`]"},
                "limit": {"type": "integer", "description": "Maximum results (default 50, at most 200)"},
            },
        },
    },
    "vault_list_folder": {
        "description": "List the sub-folders and latest files of a Vault folder (default `$`).",
        "parameters": {"type": "object", "properties": {"vault_folder": {"type": "string"}}},
    },
    "vault_file_details": {
        "description": "A Vault file's metadata, the files it uses, where it is used, and its recent versions.",
        "parameters": {"type": "object", "properties": {"vault_path": _VAULT_PATH}, "required": ["vault_path"]},
    },
    "vault_acquire_readonly": {
        "description": "Download the latest version of a Vault file for reading (never checks it out); returns its local path.",
        "parameters": {"type": "object", "properties": {"vault_path": _VAULT_PATH}, "required": ["vault_path"]},
    },
    "cad_inspect_file": {
        "description": "Open an Inventor part, assembly or drawing headlessly (not in Inventor's window) and read its "
        "iProperties, parameters (names, expressions, values, units, comments, key flag), references, assembly tree "
        "and drawing sheets. Accepts a local path or a Vault `$/...` path.",
        "parameters": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "include_parameters": {"type": "boolean"},
                "include_bom": {"type": "boolean", "description": "Assembly tree"},
                "include_references": {"type": "boolean"},
            },
            "required": ["path"],
        },
    },
    "cad_compare_designs": {
        "description": "Inspect 2-15 CAD files and summarise their shared parameters, iProperties and references, to mine rules.",
        "parameters": {
            "type": "object",
            "properties": {"paths": {"type": "array", "items": {"type": "string"}, "minItems": 2, "maxItems": 15}},
            "required": ["paths"],
        },
    },
    "inventor_status": {
        "description": "The running Inventor session: open visible documents with their Dirty and ReadOnly state, and "
        "whether a modal dialog blocks it. Never starts Inventor.",
        "parameters": {"type": "object", "properties": {}},
    },
    "inventor_inspect_live_features": {
        "description": "Feature health of an open part: end-of-part position, features below the stop node or failed, "
        "sketches, work planes and derived links. Read only.",
        "parameters": {"type": "object", "properties": {"doc_path": {"type": "string", "description": "Default: the active document"}}},
    },
    "inventor_capture_view": {
        "description": "Capture Inventor's active view as an image; returns a markdown image to show the user.",
        "parameters": {"type": "object", "properties": {"width": {"type": "integer"}, "height": {"type": "integer"}}},
    },
}
_PROPOSE_TOOLS = {
    "propose_cad_rule": {
        "description": "Propose a CAD rule for the `CAD Rules/` notes. It only becomes a note when the user approves the "
        "diff card, whatever the access mode. Cite the inspected files as evidence.",
        "parameters": {
            "type": "object",
            "properties": {
                "topic": {"type": "string", "description": "What the rule is about, e.g. `Deck parameters`"},
                "rule_title": {"type": "string"},
                "rule_body": {"type": "string", "description": "The rule in markdown"},
                "evidence_files": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["topic", "rule_title", "rule_body"],
        },
    },
    "vault_propose_checkin": {
        "description": "Propose checking files into Vault. Nothing is checked in until the user approves the check-in "
        "card in the chat (after saving in Inventor). Give the local paths of the files you changed.",
        "parameters": {
            "type": "object",
            "properties": {
                "paths": {"type": "array", "items": {"type": "string"}},
                "comment": {"type": "string", "description": "The check-in comment"},
                "keep_checked_out": {"type": "boolean"},
            },
            "required": ["paths"],
        },
    },
}
_WRITE_TOOLS = {
    "vault_checkout": {
        "description": "Check a Vault file out to the current user so it can be edited. Refused if someone else has it "
        "or Inventor has unsaved edits to it.",
        "parameters": {"type": "object", "properties": {"vault_path": _VAULT_PATH}, "required": ["vault_path"]},
    },
    "vault_undo_checkout": {
        "description": "Undo the current user's check-out of a file, discarding its local edits.",
        "parameters": {"type": "object", "properties": {"vault_path": _VAULT_PATH}, "required": ["vault_path"]},
    },
    "inventor_run_com": {
        "description": "Run a Python (default) or PowerShell script against the live Inventor session (`app` is "
        "Inventor.Application in Python). Scripts that move the end-of-part marker to the top, iterate NewFaces, assign "
        "a ReplaceFace definition or check in to Vault are refused. Use `JR-` names for anything you create.",
        "parameters": {
            "type": "object",
            "properties": {
                "script": {"type": "string"},
                "language": {"type": "string", "enum": ["python", "powershell"]},
                "timeout_seconds": {"type": "integer"},
            },
            "required": ["script"],
        },
    },
}

CAD_TOOLS: dict[str, dict[str, Any]] = {**_READ_TOOLS, **_PROPOSE_TOOLS, **_WRITE_TOOLS}


def tool_names(mode: AccessMode | str, use_vault: bool = True) -> list[str]:
    """The CAD tools offered in `mode`; without `use_vault` (Inventor working folder mode) not the Vault write tools."""
    mode = AccessMode(mode)
    names = list(_READ_TOOLS)
    if mode is not AccessMode.READ_ONLY:
        names += list(_PROPOSE_TOOLS)
    if mode is AccessMode.WRITE_DIRECTLY:
        names += list(_WRITE_TOOLS)
    return names if use_vault else [n for n in names if n not in VAULT_ONLY_TOOLS]


def tool_specs(mode: AccessMode | str, use_vault: bool = True) -> list[dict[str, Any]]:
    """OpenAI-style function specs of `tool_names(mode, use_vault)`."""
    return [{"type": "function", "function": {"name": n, **CAD_TOOLS[n]}} for n in tool_names(mode, use_vault)]


def load_space_settings(space_id: int) -> InventorVaultMcpSettings:
    """The space's Autodesk Inventor & Vault link settings from the database (the defaults if it can't be read)."""
    try:
        with database.SessionLocal() as db:
            return spaces.get_inventor_vault_settings(db, space_id)
    except Exception:  # noqa: BLE001 - a missing database must not stop a chat turn
        return InventorVaultMcpSettings()


CAD_SYSTEM_GUIDE = """

CAD MODE is on: you can work with Autodesk Inventor 2025 and its CAD files.
- Read the CAD working folder (or Vault, when the space uses it) and inspect models with the vault_* and cad_* \
tools. Inspecting with `cad_inspect_file` is headless: it never opens anything in Inventor's window.
- Learn rules by inspecting several real files (`cad_compare_designs`), then `propose_cad_rule` with the inspected \
files as evidence. A proposal is only a card the user approves; never describe a rule as saved before they do.
- The space's CAD rules are kept in a note (by default `CAD Rules/Autodesk Inventor CAD Rules.md`): follow them.
- When Vault is used, check-in always needs the user's approval: use `vault_propose_checkin` and tell the user to \
save in Inventor, then approve the card. You cannot check in yourself. Without Vault (Inventor working folder \
mode) there are no Vault tools: work on the files in the working folder.
- Never move the End of Part marker to the top, never iterate `NewFaces`, and name anything you create with a `JR-` \
prefix. If Inventor reports a modal dialog, stop and ask the user to close it.
- In READ ONLY mode, only read tools exist; check-out and live edits need WRITE DIRECTLY."""


class CadToolbox:
    """CAD tool state for one chat turn: runs tools, and collects the edit and check-in proposals they make."""

    def __init__(
        self,
        mode: AccessMode | str,
        space_id: int,
        *,
        root: Path | None = None,
        settings: Settings | None = None,
        mcp: InventorVaultMcpSettings | None = None,
    ):
        self.mode = AccessMode(mode)
        self.space_id = space_id
        self.root = Path(root) if root is not None else spaces.content_dir(space_id)
        self.mcp = mcp if mcp is not None else load_space_settings(space_id)
        self.use_vault = self.mcp.use_vault
        # Settings whose `vault_local_root` is the folder the space works in (None: none set).
        self.settings = cad_vault.settings_for_space(self.mcp, settings or get_settings())
        self.working_root = self.settings.vault_local_root
        self.proposed_edits: dict[str, ProposedEdit] = {}
        self.proposed_checkins: list[ProposedVaultCheckin] = []
        self.new_proposals: list[ProposedEdit | ProposedVaultCheckin] = []

    def propose_cad_rule(
        self, topic: str, rule_title: str, rule_body: str, evidence_files: list[str] | None = None
    ) -> dict[str, Any]:
        edit = cad_rules.build_cad_rule_proposal(
            self.root, topic, rule_title, rule_body, evidence_files, target_note_path=self.mcp.rules_note_path
        )
        self.proposed_edits[edit.path] = edit
        self.new_proposals.append(edit)
        return {"status": "proposed", "path": edit.path, "message": "Waiting for the user's approval in the chat"}

    def vault_propose_checkin(
        self, paths: list[str], comment: str = "", keep_checked_out: bool = False
    ) -> dict[str, Any]:
        proposal = cad_vault.propose_vault_checkin(paths, comment, keep_checked_out, self.settings)
        self.proposed_checkins.append(proposal)
        self.new_proposals.append(proposal)
        return {
            "status": "proposed",
            "files": [f.path for f in proposal.files],
            "warnings": proposal.warnings,
            "message": "Waiting for the user to save in Inventor and approve the check-in card in the chat",
        }

    def _tools(self) -> dict[str, Callable[..., Any]]:
        mode, s, v = self.mode.value, self.settings, self.use_vault
        return {
            "vault_status": functools.partial(cad_vault.vault_status, settings=s, use_vault=v),
            "vault_search": functools.partial(cad_vault.vault_search, settings=s, use_vault=v),
            "vault_list_folder": functools.partial(cad_vault.vault_list_folder, settings=s, use_vault=v),
            "vault_file_details": functools.partial(cad_vault.vault_file_details, settings=s, use_vault=v),
            "vault_acquire_readonly": functools.partial(cad_vault.vault_acquire_readonly, settings=s, use_vault=v),
            "cad_inspect_file": functools.partial(cad_inventor.cad_inspect_file, settings=s, use_vault=v),
            "cad_compare_designs": functools.partial(cad_inventor.cad_compare_designs, settings=s, use_vault=v),
            "inventor_status": cad_inventor.inventor_status,
            "inventor_inspect_live_features": cad_inventor.inventor_inspect_live_features,
            "inventor_capture_view": functools.partial(cad_inventor.inventor_capture_view, self.space_id),
            "propose_cad_rule": self.propose_cad_rule,
            "vault_propose_checkin": self.vault_propose_checkin,
            "vault_checkout": functools.partial(cad_vault.vault_checkout, access_mode=mode, cad_mode=True, settings=s),
            "vault_undo_checkout": functools.partial(cad_vault.vault_undo_checkout, access_mode=mode, cad_mode=True, settings=s),
            "inventor_run_com": functools.partial(cad_inventor.inventor_run_com, access_mode=mode, cad_mode=True),
        }

    def call(self, name: str, arguments: dict[str, Any]) -> Any:
        if name not in tool_names(self.mode, self.use_vault):
            raise CadToolError(f"Unknown tool: {name}")
        try:
            return self._tools()[name](**arguments)
        except TypeError as exc:
            raise CadToolError(f"Bad arguments for {name}: {exc}") from exc
        except (cad_inventor.CadError, cad_vault.VaultError, ValueError, OSError) as exc:
            raise CadToolError(str(exc)) from exc
