"""A stdio MCP server (JSON-RPC 2.0, newline-delimited, Python standard library only) that gives the Claude CLI the
CAD-mode tools of `cad_tools` for one chat turn:

    python cad_mcp.py --mode ask_first --space-id 1 --state-file <path>
        [--use-vault | --no-use-vault] [--working-root <folder>] [--rules-note <note path>]

The tools offered depend on `--mode` and on whether Vault is used (see `cad_tools.tool_names`). The space's
Autodesk Inventor & Vault link settings come from `--use-vault`, `--working-root` and `--rules-note`; any left out
are loaded from the space's `mcp_settings` in the database. Proposals the tools make (a CAD rule edit card, a
Vault check-in card) are appended to `--state-file` as JSON lines, `{"kind": "proposed_edit" | "proposed_checkin",
"data": {...}}`, which the agent reads back when the CLI finishes (`read_state_file`). stdout carries only protocol
messages: anything else the tools print goes to stderr.
"""

import argparse
import json
import sys
from pathlib import Path
from typing import Any, TextIO

BACKEND_DIR = Path(__file__).resolve().parent
PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "cad"


def _result(request_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def _error(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def read_state_file(path: str | Path) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """(proposed edits, proposed check-ins) recorded in a state file, in order; unreadable lines are skipped."""
    edits: list[dict[str, Any]] = []
    checkins: list[dict[str, Any]] = []
    try:
        lines = Path(path).read_text(encoding="utf-8").splitlines()
    except OSError:
        return edits, checkins
    for line in lines:
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if not isinstance(entry, dict) or not isinstance(entry.get("data"), dict):
            continue
        if entry.get("kind") == "proposed_edit":
            edits.append(entry["data"])
        elif entry.get("kind") == "proposed_checkin":
            checkins.append(entry["data"])
    return edits, checkins


class Server:
    def __init__(self, toolbox: Any, state_file: Path | None):
        self.toolbox = toolbox
        self.state_file = state_file

    def _record(self, proposals: list[Any]) -> None:
        if not proposals or self.state_file is None:
            return
        from schemas import ProposedEdit

        with open(self.state_file, "a", encoding="utf-8") as handle:
            for proposal in proposals:
                kind = "proposed_edit" if isinstance(proposal, ProposedEdit) else "proposed_checkin"
                handle.write(json.dumps({"kind": kind, "data": proposal.model_dump(mode="json")}, ensure_ascii=False) + "\n")

    def list_tools(self) -> list[dict[str, Any]]:
        import cad_tools

        return [
            {"name": name, "description": cad_tools.CAD_TOOLS[name]["description"], "inputSchema": cad_tools.CAD_TOOLS[name]["parameters"]}
            for name in cad_tools.tool_names(self.toolbox.mode, getattr(self.toolbox, "use_vault", True))
        ]

    def call_tool(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        import cad_tools

        before = len(self.toolbox.new_proposals)
        try:
            result = self.toolbox.call(name, arguments)
            is_error = False
        except cad_tools.CadToolError as exc:
            result, is_error = {"error": str(exc)}, True
        except Exception as exc:  # noqa: BLE001 - never kill the server on one bad call
            result, is_error = {"error": f"{type(exc).__name__}: {exc}"}, True
        self._record(self.toolbox.new_proposals[before:])
        return {"content": [{"type": "text", "text": json.dumps(result, default=str, ensure_ascii=False)}], "isError": is_error}

    def handle(self, message: dict[str, Any]) -> dict[str, Any] | None:
        """The response to one JSON-RPC message, or None for a notification."""
        method, request_id = message.get("method"), message.get("id")
        params = message.get("params") if isinstance(message.get("params"), dict) else {}
        if request_id is None:  # notifications (initialized, cancelled, ...) get no answer
            return None
        if method == "initialize":
            return _result(
                request_id,
                {
                    "protocolVersion": params.get("protocolVersion") or PROTOCOL_VERSION,
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": SERVER_NAME, "version": "1.0"},
                },
            )
        if method == "ping":
            return _result(request_id, {})
        if method == "tools/list":
            return _result(request_id, {"tools": self.list_tools()})
        if method == "tools/call":
            arguments = params.get("arguments")
            if not isinstance(params.get("name"), str) or not isinstance(arguments or {}, dict):
                return _error(request_id, -32602, "tools/call needs a tool name and an arguments object")
            return _result(request_id, self.call_tool(params["name"], arguments or {}))
        return _error(request_id, -32601, f"Method not found: {method}")

    def serve(self, stdin: TextIO, stdout: TextIO) -> None:
        for line in stdin:
            line = line.strip()
            if not line:
                continue
            try:
                message = json.loads(line)
                if not isinstance(message, dict):
                    raise ValueError("a JSON-RPC message is an object")
            except ValueError as exc:
                response: dict[str, Any] | None = _error(None, -32700, f"Parse error: {exc}")
            else:
                response = self.handle(message)
            if response is not None:
                stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
                stdout.flush()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--mode", choices=["read_only", "ask_first", "write_directly"], default="read_only")
    parser.add_argument("--space-id", type=int, default=1)
    parser.add_argument("--state-file")
    parser.add_argument("--use-vault", action=argparse.BooleanOptionalAction, default=None)
    parser.add_argument("--working-root", help="The folder the CAD tools work in (Vault folder or Inventor working folder)")
    parser.add_argument("--rules-note", help="The note holding the CAD rules, relative to the space's content/")
    args = parser.parse_args(argv)
    protocol_out = sys.stdout
    sys.stdout = sys.stderr  # stray prints from the tools must not corrupt the protocol stream
    if hasattr(protocol_out, "reconfigure"):
        protocol_out.reconfigure(encoding="utf-8")
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    sys.path.insert(0, str(BACKEND_DIR))
    import cad_tools

    mcp = cad_tools.load_space_settings(args.space_id)
    if args.use_vault is not None:
        mcp.use_vault = args.use_vault
    if args.working_root:
        if mcp.use_vault:
            mcp.vault_folder = args.working_root
        else:
            mcp.inventor_working_folder = args.working_root
    if args.rules_note:
        mcp.rules_note_path = args.rules_note
    toolbox = cad_tools.CadToolbox(args.mode, args.space_id, mcp=mcp)
    Server(toolbox, Path(args.state_file) if args.state_file else None).serve(sys.stdin, protocol_out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
