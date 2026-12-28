# Implementation Plan: Autodesk Vault, Headless CAD Rule Mining & Guarded Live Inventor Integration (`phase-21-inventor-vault-cad`)

## 0. Critical Invariants & Multi-Agent Workflow (`GEMINI.md`)

1. **Dev Server Inactivity Rule:** Neither `uvicorn` (port `8000`) nor `vite` (port `5173`) may run while files are being edited.
2. **Branch:** `phase-21-inventor-vault-cad` (never commit directly to `main`).
3. **Role Segregation:**
   - **Jibby (Claude Code):** Owns all non-UI / backend code (`backend/`, `scripts/`, C# Vault bridge, and `backend/tests/`). Must **never** edit `desktop/`.
   - **Iris (`gemini-4-neon-xhigh`):** Sole developer for `desktop/` (`CopilotChat.tsx`, `SpacePreferences.tsx`, Playwright tests, and `desktop/screenshots/`).
   - **Preserve unrelated uncommitted files:** Do not revert or modify `CLAUDE.md`, `GEMINI.md`, `docs/AGENT_SETUP.md`, `docs/AGENT-SETUP.md`, `docs/ASSISTANT_ARCHITECTURE.md`, or `desktop/dev-dist/sw.js`.

---

## 1. Design Decisions

- **Vault Check-Out / Check-In Policy:**
  - **Check-Out & Undo Check-Out:** Allowed automatically when `cad_mode=True` and `access_mode == "write_directly"` (refused in `read_only` and `ask_first`), after verifying the file is not checked out to another user and is not `Dirty` with conflicting unsaved edits in Inventor.
  - **Check-In:** **ALWAYS requires explicit human approval** in every mode (including `write_directly`). No direct check-in tool is exposed to the LLM; the LLM can only call `vault_propose_checkin`, which renders an interactive `VaultCheckinCard` in chat (`POST /api/cad/apply-checkin` on user click).
- **Vault Basic 2025 Connection Cascade:**
  1. **Active Inventor Sign-In First:** Reuse Inventor's active Vault add-in connection (`Connectivity.InventorAddin.EdmAddin.EdmSecurity.Instance.VaultConnection`) via an in-repo Inventor 2025 COM Add-in (`CopilotInventorAddin.dll` + `%APPDATA%\Autodesk\Inventor 2025\Addins\DailyCopilot.VaultBridge.addin`).
  2. **Standalone VDF Login Second:** When Inventor is closed (or not signed into Vault / add-in not yet loaded), connect out-of-process via `VaultBridge.exe` using `Autodesk.DataManagement.Client.Framework.Vault.Library.ConnectionManager.LogIn(...)` with `COPILOT_VAULT_*` settings from `backend/.env`.
  3. **Local Workspace Fallback Third:** If neither server connection is active, read operations fall back gracefully to the local synced working folder (`C:\Spirit Yachts`) while reporting `auth_source: "local_workspace"`.
- **CAD Rules Storage:**
  - Stored **only** in Daily Copilot as Markdown notes inside a `CAD Rules/` folder flagged `is_reference=True` (`FolderMeta`) in the Space, with a **one-time idempotent import** from `C:\Users\designer\.claude\projects\C--Spirit-Yachts\memory\*.md` (no ongoing two-way sync back to Claude Code).
  - Proposed CAD rules (`propose_cad_rule`) **always** route through `ProposedEdit` diff cards (`ask_first` approval semantics, even if the chat is in `write_directly` mode) so Jose reviews every rule before it enters permanent `CAD Rules/` Reference Data.

---

## 2. Backend & C# Vault Bridge Specification (Owned by Jibby)

### 2.1 Configuration (`backend/config.py` & `backend/.env.example`)
Add the following settings to `Settings` in `backend/config.py` (with `_blank_to_none` applied to optional string/`SecretStr` fields so empty `.env` keys resolve to `None`):
- `vault_local_root: Path = Path(r"C:\Spirit Yachts")`
- `vault_client_dir: Path = Path(r"C:\Program Files\Autodesk\Vault Client 2025\Explorer")`
- `inventor_bin_dir: Path = Path(r"C:\Program Files\Autodesk\Inventor 2025\Bin")`
- `vault_server: str | None = None`
- `vault_name: str | None = None`
- `vault_user: str | None = None`
- `vault_password: SecretStr | None = None`
- `vault_auth: Literal["standard", "windows"] = "standard"`
- `claude_spirit_memory_dir: Path = Path(r"C:\Users\designer\.claude\projects\C--Spirit-Yachts\memory")`

Update `backend/.env.example` with commented/blank `COPILOT_VAULT_SERVER=`, `COPILOT_VAULT_NAME=`, `COPILOT_VAULT_AUTH=standard`, `COPILOT_VAULT_USER=`, `COPILOT_VAULT_PASSWORD=`, `COPILOT_VAULT_LOCAL_ROOT=C:\Spirit Yachts`.

### 2.2 C# Vault Basic 2025 Bridge (`backend/vault_bridge/` & `scripts/install_inventor_bridge.py`)
Create `backend/vault_bridge/` compiled via `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` (`/platform:x64`, C# 5 compatible syntax — **do NOT use C# 6+ features** like `$"..."` string interpolation, `?.` null-conditional operators, `nameof()`, or auto-property initializers):

1. **`backend/vault_bridge/VaultCore.cs`:**
   - Shared C# 5 class operating on a VDF `Connection` object using `Autodesk.DataManagement.Client.Framework.Vault.dll`, `Autodesk.DataManagement.Client.Framework.dll`, `Autodesk.Connectivity.WebServices.dll`, and `Autodesk.Connectivity.Extensibility.Framework.dll` from `C:\Program Files\Autodesk\Vault Client 2025\Explorer\`, with `System.Web.Script.Serialization.JavaScriptSerializer` from `System.Web.Extensions.dll` for JSON serialization.
   - **CRITICAL PITFALL — `AssemblyResolve` StackOverflow Prevention:**
     - Both `VaultBridge.cs` (`Main`) and `CopilotInventorAddin.cs` (`Activate`) MUST register `AppDomain.CurrentDomain.AssemblyResolve` **before** calling any method (`[MethodImpl(MethodImplOptions.NoInlining)]`) that references VDF/WebServices types.
     - Inside `AssemblyResolve`:
       1. Extract simple name: `string simple = args.Name.Split(',')[0].Trim();`
       2. **Immediately return `null` if `simple.EndsWith(".resources", StringComparison.OrdinalIgnoreCase)`** (prevents infinite `.resources` satellite recursion / `StackOverflowException`).
       3. Guard with a `[ThreadStatic] static HashSet<string> resolving` set so recursive resolves return `null`.
       4. Probe `COPILOT_VAULT_CLIENT_DIR` (default `C:\Program Files\Autodesk\Vault Client 2025\Explorer`) and `COPILOT_INVENTOR_BIN_DIR` (`C:\Program Files\Autodesk\Inventor 2025\Bin`), calling `Assembly.LoadFrom(candidate)` when `File.Exists(candidate)`.
   - **Verified VDF / WebServices Signatures (`Vault Client 2025` v30.0.0.0):**
     - `ConnectionManager.LogIn(serverName, vaultName, userName, password, AuthenticationFlags.Standard /* or WindowsAuthentication */, null)`
     - `ConnectionManager.LogOut(conn)`
     - `conn.WorkingFoldersManager.GetWorkingFolder("$").FullPath`
     - `conn.WebServiceManager.DocumentService`:
       - `FindFoldersByPaths(string[] paths)` / `GetFoldersByParentIds(long[] parentIds, bool recurse)` / `FindLatestFilesByFolderId(long folderId, bool includeHidden)`
       - `FindFilesBySearchConditions(SrchCond[] conditions, SrchSort[] sortConditions, long[] folderIds, bool recurseFolders, bool latestOnly, ref string bookmark, out SrchStatus searchstatus)`
       - `FindLatestFilesByPaths(string[] filePaths)` / `FindFilesByMasterId(long masterId)`
       - `GetFileAssociationsByIds(long[] fileIds, FileAssociationTypeEnum parentAssociationType, bool parentRecurse, FileAssociationTypeEnum childAssociationType, bool childRecurse, bool includeRelatedDocuments, bool includeHidden)`
     - `conn.FileManager`:
       - `AcquireFiles(AcquireFilesSettings settings)` (`AcquisitionOption.Download` / `AcquisitionOption.Checkout`)
       - `UndoCheckoutFile(FileIteration file, FilePathAbsolute localFilePath)`
       - `AddFile(Folder parent, string comment, FileAssocParam[] associations, BOM bom, FileClassification classification, bool hidden, FilePathAbsolute localPathWithFileName)`
       - `CheckinFile(FileIteration file, string comment, bool keepCheckedOut, FileAssocParam[] associations, BOM bom, bool copyBom, string newFileName, FileClassification classification, bool hidden, FilePathAbsolute filePath)`
   - **Operations implemented in `VaultCore`:**
     - `status`: `{ok, connected, auth_source, server, vault_name, user_name, local_root}`
     - `search`: query by filename/substring, optional `vault_folder` (e.g. `"$/Projects/P5002"`), optional `extensions` (`[".ipt", ".iam", ".dwg"]`), `limit` (default 50, max 200).
     - `list_folder`: lists subfolders and latest files in `vault_folder` (default `"$"`).
     - `file_details`: returns file metadata + `uses` (children) + `where_used` (parents) + recent version history.
     - `acquire_readonly`: downloads latest file iteration to `target_dir` (e.g. `<data_dir>/vault_cache/`) or to the mapped working folder if missing locally. **Never passes `Checkout`.**
     - `checkout`: checks `IsCheckedOut`; fails cleanly if checked out to another user; succeeds idempotently if already checked out to current user; otherwise acquires with `AcquisitionOption.Checkout`.
     - `undo_checkout`: undoes check-out ONLY if `IsCheckedOutToCurrentUser` is true.
     - `checkin`: resolves `vaultFolder` and existing `vaultFile` (or `AddFile` if new), resolves `child_vault_paths` via `FindLatestFilesByPaths` (aborting if any CAD child is missing from Vault), preserves existing non-superseded associations, and calls `CheckinFile(..., associations, null, /*copyBom*/ true, Path.GetFileName(localPath), FileClassification.None, false, new FilePathAbsolute(localPath))` returning `{ok: true, version: ..., vault_path: ...}`.

2. **`backend/vault_bridge/CopilotInventorAddin.cs` + `DailyCopilot.VaultBridge.addin`:**
   - C# 5 Inventor `ApplicationAddInServer` with `[ComVisible(true)]`, `[Guid("D4C11E70-8F3B-4A2E-9E61-7C9B42F0A210")]`.
   - Adds **no ribbon buttons** (leaves `SpiritYachtsRibbon.dll` untouched).
   - `Automation` property returns a `[ComVisible(true)]` `BridgeAutomation` instance with `public string ExecuteVaultJson(string requestJson)`.
   - Locates `"Connectivity.InventorAddin.EdmAddin"` -> `"Connectivity.InventorAddin.EdmAddin.EdmSecurity"` -> `Instance.VaultConnection`; if `IsConnected` is true, dispatches to `VaultCore` with `auth_source = "inventor_addin"`; otherwise returns `{"ok":false,"not_connected":true,"reason":"Inventor Vault add-in is not signed in"}`.

3. **`backend/vault_bridge/VaultBridge.cs`:**
   - Reads JSON request from `stdin`, writes JSON response to `stdout`.
   - Step 1: Unless `request["skip_inventor"] == true`, tries `Marshal.GetActiveObject("Inventor.Application")` -> `ApplicationAddIns.ItemById("{D4C11E70-8F3B-4A2E-9E61-7C9B42F0A210}").Automation` -> `ExecuteVaultJson(rawJson)`.
   - Step 2: Reads `COPILOT_VAULT_SERVER`, `COPILOT_VAULT_NAME`, `COPILOT_VAULT_AUTH`, `COPILOT_VAULT_USER`, `COPILOT_VAULT_PASSWORD` from env, logs in via `VDF.Library.ConnectionManager.LogIn(...)`, runs `VaultCore` (`auth_source = "standalone_vdf"`), and logs out in `finally`.
   - Step 3: Otherwise outputs `{"ok":false,"not_connected":true,"reason":"..."}`.

4. **Build & Add-in Installer (`backend/vault_bridge/build.py` & `scripts/install_inventor_bridge.py`):**
   - `build.py` invokes `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` (`/platform:x64`) to compile `backend/vault_bridge/bin/VaultBridge.exe` and `backend/vault_bridge/bin/CopilotInventorAddin.dll` (idempotent; handles locked DLL gracefully if Inventor already loaded it).
   - `install_addin()` writes `%APPDATA%\Autodesk\Inventor 2025\Addins\DailyCopilot.VaultBridge.addin`.

### 2.3 Python Vault Wrapper & Local Fallback (`backend/cad_vault.py`)
- Auto-builds `VaultBridge.exe` if missing and invokes it via `subprocess.run(..., input=json_payload, env=vault_env, timeout=60)` (scrubbing passwords from errors/logs).
- **Local Workspace Fallback:** For `vault_status`, `vault_search`, `vault_list_folder`, and `vault_file_details`, falls back to scanning `settings.vault_local_root` (`C:\Spirit Yachts`, skipping `_V` and `OldVersions` unless requested), mapping paths <-> `$/...`, reading `FILE_ATTRIBUTE_READONLY`, and tagging `"source": "local_workspace_fallback"`.
- **Approval-Gated Check-In (`propose_vault_checkin` & `apply_vault_checkin`):**
  - `propose_vault_checkin(paths, comment, keep_checked_out=False)`: checks `cad_inventor.get_dirty_open_documents()`, computes SHA-256 `file_hash`, extracts CAD child dependencies via `cad_inventor.get_cad_child_paths(path)` (`ApprenticeServer`), orders bottom-up (`.ipt` -> derived `.ipt` -> `.iam` -> `.idw`/`.dwg` -> other), queries Vault status/version/associations if connected, and returns `ProposedVaultCheckin`.
  - `apply_vault_checkin(request)`: re-checks dirty open Inventor docs (`409 Conflict` if dirty), re-checks `sha256` (`409 Conflict` if modified since proposal), executes bottom-up `checkin` via `VaultBridge.exe`, and logs a `HistoryRecord` (`entity_type="VaultFile"`, `action="checkin"`, `source="copilot_vault_approved"`).

### 2.4 Headless CAD Inspector & Guarded Live Inventor COM (`backend/cad_inventor.py`)
- Uses `pythoncom.CoInitialize()` / `pythoncom.CoUninitialize()` around all COM calls on FastAPI worker threads.
- **Headless `ApprenticeServer` tools:**
  - `cad_inspect_file(path, include_parameters=True, include_bom=True, include_references=True)`: resolves local or Vault `$/...` paths (auto-acquiring read-only into `<data_dir>/vault_cache/` if needed), opens via `Inventor.ApprenticeServer`, closes cleanly in `finally`, and extracts `document_type`, `iproperties`, `parameters` (names, expressions/formulas, values, units, comments, key flag), `references`, `assembly_tree`, and `drawing_sheets`.
  - `cad_compare_designs(paths)`: inspects 2–15 CAD files and produces an aggregated pattern summary for rule mining.
- **Live `Inventor.Application` COM tools:**
  - `inventor_status()`: connects via `GetActiveObject("Inventor.Application")` (never spawns a new instance), checks modal blocking dialogs via `ctypes.windll.user32` BEFORE touching COM properties, and reports open visible documents + `Dirty` / `ReadOnly` state.
  - `inventor_inspect_live_features(doc_path=None)`: checks `modal_dialog_blocking`, inspects EOP position, feature health (`11785` below stop node, `11783` failed), sketches, work planes, and derived links. **Never iterates `ReplaceFaceFeature.Definition.NewFaces`** (`.Count` only) and skips `.Definition` on `11783` features.
  - `inventor_capture_view(space_id, width=1600, height=1000)`: calls `app.ActiveView.SaveAsBitmap(...)`, saves into space `.assets/` via `file_layer.save_asset(...)`, and returns `{url, asset_name, markdown_image, active_document}`.
  - `inventor_run_com(script, language="python", timeout_seconds=120)`: **write_directly + cad_mode only**; validates via `validate_inventor_script(script)` (blocking `SetEndOfPartToTopOrBottom(False/$false/0)`, `NewFaces.Item`/iteration, `ReplaceFace...Definition =`, and direct `CheckinFile`/`VaultCheckin`), checks `modal_dialog_blocking`, snapshots `dirty_before`/`dirty_after` and EOP position, and runs the script.

### 2.5 CAD Rules Importer & Rule Proposal Engine (`backend/cad_rules.py`)
- `CAD_RULES_FOLDER = "CAD Rules"`
- `ensure_cad_rules_folder(db, space_id)` creates `<space>/content/CAD Rules/` and marks `FolderMeta(is_reference=True)`.
- `import_claude_cad_memory(db, space_id, overwrite=False, memory_dir=None)` performs a one-time idempotent import of `C:\Users\designer\.claude\projects\C--Spirit-Yachts\memory\*.md` into `CAD Rules/*.md` with clean Daily Copilot front-matter (`type: cad-rule`, `state: published`, `tags: ["cad", "inventor", "vault"]`).
- `build_cad_rule_proposal(root, topic, rule_title, rule_body, evidence_files=None)` **always** returns a `ProposedEdit` (never writes directly to disk during the chat turn, even in `write_directly` mode) so Jose approves every rule via an `EditCard` diff.

### 2.6 Schemas, Stdio MCP Server, Agent Tool Loop & Endpoints (`backend/schemas.py`, `backend/cad_mcp.py`, `backend/agent.py`, `backend/main.py`)
- **`backend/schemas.py`:** Add `cad_mode: bool = False` on `ChatRequest`; add `VaultCheckinFileItem`, `ProposedVaultCheckin`, `ApplyVaultCheckinRequest`, `ApplyVaultCheckinResponse`, `CadStatusResponse`; add `proposed_checkins: list[ProposedVaultCheckin] = Field(default_factory=list)` to `ChatResponse` with `@model_serializer(mode="wrap")` omitting `"proposed_checkins"` when empty for strict backward compatibility with existing tests.
- **`backend/cad_mcp.py`:** Pure Python stdlib JSON-RPC 2.0 stdio MCP server exposing the mode-filtered CAD/Vault tools and appending proposals to `--state-file`.
- **`backend/agent.py`:** Auto-enable `effective_cad_mode` when `cad_mode=True` or prompt starts with `/inventor`, `/vault-learn`, or `/learn-cad`; wire `CAD_TOOLS` into `_litellm_turn` and `--mcp-config` + `--allowedTools` + `--add-dir <vault_local_root>` into Claude CLI turns; collect `proposed_edits` & `proposed_checkins` from `--state-file`.
- **`backend/main.py`:** Forward `cad_mode`; auto-mark `CAD Rules` as Reference Data in `apply_edit`; seed `/inventor`, `/vault-learn`, `/learn-cad` in `DEFAULT_PROMPTS`; add `GET /api/cad/status`, `POST /api/cad/import-claude-memory`, `POST /api/cad/install-addin`, `POST /api/cad/apply-checkin`.

---

## 3. Frontend UI Specification (`desktop/` — Owned Solely by Iris)

1. **`desktop/src/components/CopilotChat.tsx`:**
   - Persist `cadMode` in `localStorage` (`"copilot.cadMode"`), render toggle pill (`data-testid="cad-mode-toggle"`) + `CAD:` context chip, and send `cad_mode` in `/api/chat/stream`.
   - Add `VaultCheckinCard` approval UI (`data-testid="vault-checkin-comment"`, `data-testid="vault-checkin-keep"`, `data-testid="vault-checkin-approve"`, `data-testid="vault-checkin-reject"`) calling `POST /api/cad/apply-checkin`, with `sanitizeThread` and `historyContent` support.
   - Add human-readable `describeToolCall` labels (stripping optional `mcp__cad__` prefix).
2. **`desktop/src/pages/SpacePreferences.tsx`:**
   - Add `CadVaultSection` (`id="cad-vault"`) showing Inventor & Vault status, `Install Inventor Bridge Add-in` button (`POST /api/cad/install-addin`), and `Import Claude Code CAD Memory` button (`POST /api/cad/import-claude-memory`, `data-testid="import-claude-cad-memory"`).
3. **`desktop/tests/cad-vault-assistant.spec.ts` & `desktop/screenshots/`:**
   - Playwright E2E tests covering CAD toggle persistence & payload, `VaultCheckinCard` + `propose_cad_rule` diff card rendering + check-in approval & 409 handling, and Space Preferences Claude memory import.
   - Visual verification screenshots: `desktop/screenshots/cad-mode-chat-checkin-card.png` and `desktop/screenshots/space-preferences-cad-vault.png`.

---

## 4. Manual User-Driven Testing Plan (For Jose After Local QA Passes)

1. **Install Bridge & Import Existing CAD Knowledge:**
   - Start Daily Copilot (`start_tray.cmd` or `uvicorn` + `vite`), open **Space Preferences → CAD & Autodesk Vault** (`/space-preferences#cad-vault`).
   - Click **Install Inventor Bridge Add-in** (if not yet installed; restart Inventor 2025 once if Inventor was already open so it loads `DailyCopilot.VaultBridge.addin` and shares your Vault Basic sign-in).
   - Click **Import Claude Code CAD Memory** and verify `CAD Rules/` appears in the sidebar marked as **Reference Data**, containing your imported Spirit Yachts notes (`Inventor Automation & Guardrails`, `P5002 - Deck Performance`, `C7801 - Deck Structure`, etc.).
2. **Headless Vault Search & CAD Rule Learning (`Ask first` + `CAD` Mode):**
   - In Co-pilot chat, select your Claude (or Gemini) model, keep **Ask first** selected, and toggle **CAD** on.
   - Run `/vault-learn $/Projects/P5002` (or ask it to inspect a couple of Spirit Yachts `.ipt` / `.dwg` files in `C:\Spirit Yachts`).
   - Verify tool progress shows Vault search/acquire and `ApprenticeServer` CAD model inspection (without opening anything in Inventor), and that a **NEW NOTE / NOTE EDIT** diff card appears for `CAD Rules/...` citing the inspected Vault files before saving.
3. **Live Inventor Inspection & Viewport Capture:**
   - Open an assembly or drawing in **Autodesk Inventor 2025**, leave `CAD` mode on, and ask *"Check what's open in Inventor, list any failed or parked features, and capture a screenshot of the active view."*
   - Verify the assistant returns an inline screenshot from `ActiveView.SaveAsBitmap` and lists open/dirty docs without disturbing your End-of-Part marker.
4. **Guarded Live Edits & Approval-Gated Vault Check-In (`Write directly` + `CAD` Mode):**
   - Switch to **Write directly** + **CAD**, open a non-production test/scratch part or ask to check out a test file, verify Vault Check-Out clears read-only status silently, make a small parameter/feature edit (`JR-` naming), and ask the assistant to check it in.
   - Verify a **VAULT CHECK-IN** approval card appears in chat:
     - Click **Approve Check-In** *before* saving in Inventor -> verify Daily Copilot blocks with a `409` warning telling you to save in Inventor first.
     - Save in Inventor, edit the check-in comment if desired, and click **Approve Check-In** -> verify it checks in cleanly (or click **Reject** if testing without committing to company Vault).


---

## 5. Refinement: Generic `MCP servers` Hub & `Autodesk Inventor & Vault link`

To keep Daily Copilot generic across workspaces and ready for future MCP integrations (instead of hardcoding a specific company setup or importing from Claude Code), the following refinements apply on branch `phase-21-inventor-vault-cad`:

### 5.1 Backend & Data Model Updates (Owned by Jibby)
- **Generic Configuration (`backend/config.py`, `backend/.env.example`):**
  - `vault_local_root: Path | None = None` (default `None`; no hardcoded workspace path).
  - Remove `claude_spirit_memory_dir` and all Claude memory import logic.
- **Per-Space MCP Settings (`backend/models.py`, `backend/schemas.py`, `backend/spaces.py`):**
  - `Space.mcp_settings` JSON column storing `SpaceMcpSettings` (`inventor_vault: InventorVaultMcpSettings` with `enabled`, `use_vault`, `vault_folder`, `inventor_working_folder`, `rules_note_path` defaulting to `"CAD Rules/Autodesk Inventor CAD Rules.md"`, plus `extra="allow"` for future MCP connectors).
  - Automatic SQLite migration via `database._add_missing_columns()` and automatic path updates in `spaces.relocate()` when a linked rules note is moved or renamed.
- **Native Folder Picker (`backend/local_files.py`, `backend/main.py`):**
  - `POST /api/local-files/pick-folder` (localhost-guarded like `/api/local-files/open`) launching a Windows `FolderBrowserDialog` and returning `{ path: str | None }`.
- **Generic CAD Rules Note (`backend/cad_rules.py`, `backend/main.py`):**
  - Remove `POST /api/cad/import-claude-memory`, `CadImportRequest`, and `import_claude_cad_memory`.
  - Seed **`CAD Rules/Autodesk Inventor CAD Rules.md`** (`# Autodesk Inventor CAD Rules`) in `CAD Rules/` (`is_reference=True`) on space creation/migration, and expose `POST /api/cad/ensure-rules-note` (`EnsureCadRulesNoteRequest` -> `EnsureCadRulesNoteResponse`).
  - `propose_cad_rule` targets the space's linked `rules_note_path` (or `CAD Rules/Autodesk Inventor CAD Rules.md`), and `agent.py` injects `<cad_rules_note>` when the linked note lives outside `is_reference` folders.
- **Vault vs. Inventor Working Folder Routing (`backend/cad_vault.py`, `backend/cad_inventor.py`, `backend/cad_tools.py`, `backend/cad_mcp.py`, `backend/agent.py`):**
  - `inventor_status()` also reports `active_project_folder` from `app.DesignProjectManager.ActiveDesignProject`.
  - When `use_vault=True`, uses `vault_folder` (+ Vault server / local Vault fallback + `vault_checkout` / `vault_undo_checkout` / `vault_propose_checkin`).
  - When `use_vault=False` (*Inventor working folder mode*), skips `VaultBridge.exe`, omits `vault_checkout` / `vault_undo_checkout` / `vault_propose_checkin`, and reads/inspects CAD files directly from `inventor_working_folder`.
  - Remove all hardcoded `"Spirit Yachts"` references from `cad_tools.py`, `cad_rules.py`, `cad_vault.py`, `agent.py`, `main.py`, and `config.py`.

### 5.2 Desktop UI Updates (Owned by Iris)
- **`desktop/src/lib/space.tsx`:** Add `InventorVaultMcpSettings` and `SpaceMcpSettings` to `Space` and `SpaceUpdate`.
- **`desktop/src/pages/SpacePreferences.tsx`:**
  - Replace `CadVaultSection` with **`McpServersSection`** (`#mcp-servers`, heading **`MCP servers`**), containing the **`Autodesk Inventor & Vault link`** card:
    - Enable/disable switch (`data-testid="mcp-inventor-enabled"`).
    - Mode switch (`Vault directory` vs `Inventor working folder (no Vault)`), folder input + **`Browse…`** (`POST /api/local-files/pick-folder`) + **`Save`** + **`Clear`** + **`Use active Inventor project folder`** quick-fill when Inventor is running.
    - Inventor 2025 status + Vault Basic 2025 status (when `use_vault=true`).
    - **`CAD RULES NOTE`** picker (`data-testid="cad-rules-note-select"`) allowing any note in the space to be linked, **`Open note`** link, and **`Create "Autodesk Inventor CAD Rules" note`** (`POST /api/cad/ensure-rules-note`, `data-testid="ensure-cad-rules-note"`). Zero Claude import buttons or copy.
- **`desktop/src/components/CopilotChat.tsx`:** Mode-aware context chip (`CAD: disabled in MCP servers`, `CAD: live Inventor` when `use_vault=false`, `CAD: live Inventor & Vault` when `use_vault=true`).
- **`desktop/tests/cad-vault-assistant.spec.ts` & `desktop/screenshots/`:** Generic fixtures, tests for `#mcp-servers`, folder browse/save, `use_vault=false`, rules note linking & creation, and refreshed screenshots (`space-preferences-mcp-servers.png` and `cad-mode-chat-checkin-card.png`).

### 5.3 Updated Manual User-Driven Testing Plan (Generic MCP Workflow)
1. **Configure `MCP servers` → `Autodesk Inventor & Vault link`:**
   - Open **Space Preferences → MCP servers** (`/space-preferences#mcp-servers`).
   - Verify the **`Autodesk Inventor & Vault link`** card renders with **Vault directory** and **Inventor working folder (no Vault)** options.
   - Click **`Browse…`** to select your Vault working folder (or switch to **Inventor working folder (no Vault)** and click **`Use active Inventor project folder`** / **`Browse…`**), then click **`Save`**.
   - In **`CAD RULES NOTE`**, verify **`CAD Rules/Autodesk Inventor CAD Rules.md`** is linked (or click **`Create "Autodesk Inventor CAD Rules" note`** / pick any custom note in your space and click **`Open note`** to review/edit the rules).
2. **Test Vault / Working-Folder Rule Learning (`Ask first` + `CAD`):**
   - Enable **`CAD`** in chat and run `/vault-learn` against a folder or assembly inside your configured directory; verify it reads files headlessly and proposes a diff card against your linked CAD rules note.
3. **Test Live Inventor Inspection & Viewport Capture:**
   - With a model or drawing open in Inventor 2025, ask the assistant to check open/dirty docs and capture the active view.
4. **Test Approval-Gated Vault Check-In (`Write directly` + `CAD` + Vault mode):**
   - On a non-production test file in Vault mode, verify check-out, guarded edit, `409` block while unsaved in Inventor, and check-in approval/rejection via `VaultCheckinCard`.
