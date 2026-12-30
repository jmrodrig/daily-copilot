import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";

import ColorPicker from "../components/ColorPicker";
import { Tag } from "../components/TriageBoard";
import { errorDetail, getJson, message, PROMPTS_CHANGED, sendJson, type SavedPrompt } from "../lib/api";
import { checkLocalFile, copyText } from "../lib/localFiles";
import { pillStyle } from "../lib/colors";
import {
  notePath,
  useSpace,
  type CustomFieldDef,
  type CustomFieldType,
  type InventorVaultMcpSettings,
  type Space,
  type SpaceDefaultFolders,
  type SpaceMcpSettings,
} from "../lib/space";
import { DEFAULT_STATUS_COLORS, statusColor, STATUS_LABELS, STATUSES, type ProjectOption, type ProjectUpdate, type StatusFlow, type TaskStatus } from "../lib/tasks";
import { useTitle } from "../lib/title";

export default function SpacePreferences() {
  const { space, updateSpace } = useSpace();
  const [name, setName] = useState(space?.name ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useTitle("Space preferences");
  const { hash } = useLocation();

  // `/space-preferences#projects` (from a project folder's menu) scrolls to that section once it's there; the older
  // `#cad-vault` link opens MCP servers.
  useEffect(() => {
    if (hash && space) document.getElementById(hash === "#cad-vault" ? "mcp-servers" : hash.slice(1))?.scrollIntoView();
  }, [hash, space?.id]);

  // Reset the form when the active space changes (or the spaces finish loading).
  useEffect(() => {
    setName(space?.name ?? "");
    setError(null);
    setSaved(false);
  }, [space?.id, space?.name]);

  const trimmed = name.trim();
  const valid = space !== undefined && trimmed !== "" && trimmed !== space.name;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!space || !valid || saving) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      await updateSpace(space.id, { name: trimmed });
      setSaved(true);
    } catch (err: unknown) {
      setError(message(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex max-w-3xl flex-col gap-5 px-9 py-7">
      <header>
        <div className="font-mono text-xs tracking-[0.06em] text-text-muted">SPACE PREFERENCES</div>
        <h1 className="mt-1 text-[29px] font-semibold">{space?.name ?? "Space"}</h1>
        <div className="mt-1 text-[15px] text-text-muted">Configure the current space.</div>
      </header>

      <section className="panel flex flex-col gap-3" aria-label="General">
        <h2 className="text-base font-semibold">General</h2>
        {space === undefined ? (
          <p className="text-[15px] text-text-muted">Loading…</p>
        ) : (
          <form onSubmit={save} className="flex flex-col gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-semibold tracking-[0.08em] text-text-muted">NAME</span>
              <input
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setSaved(false);
                }}
                className="field"
                maxLength={64}
                required
              />
            </label>
            {error && <p className="text-xs text-accent">Could not save ({error}).</p>}
            {saved && <p className="text-xs text-text-secondary">Saved.</p>}
            <div className="flex gap-2">
              <button type="submit" className="btn-primary" disabled={!valid || saving}>
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        )}
      </section>

      {space && <DefaultFoldersEditor key={`folders-${space.id}`} space={space} onSave={(default_folders) => updateSpace(space.id, { default_folders })} />}
      {space && <StatusFlowEditor key={`flow-${space.id}`} space={space} onSave={(status_flow) => updateSpace(space.id, { status_flow })} />}
      {space && (
        <StatusColorsEditor
          key={`colors-${space.id}`}
          space={space}
          onSave={(colors) => updateSpace(space.id, { status_colors: { ...space.status_colors, ...colors } })}
        />
      )}
      {space && (
        <CustomFieldsEditor
          key={`fields-${space.id}`}
          space={space}
          onSave={({ fields, renames }) => updateSpace(space.id, { custom_fields_schema: fields, renamed_options: renames })}
        />
      )}
      {space && (
        <RagFoldersEditor key={`rag-${space.id}`} space={space} onSave={(rag_folders) => updateSpace(space.id, { rag_folders })} />
      )}
      {space && <McpServersSection key={`mcp-${space.id}`} space={space} />}
      {space && <SavedPromptsEditor key={`prompts-${space.id}`} spaceId={space.id} />}
      {space && <ProjectsEditor key={`projects-${space.id}`} spaceId={space.id} />}
    </div>
  );
}

/** Save state shared by the preference sections: a Save button, then "Saved." or the error. */
function useSaver<T>(onSave: (value: T) => Promise<unknown>) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  async function save(value: T) {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      await onSave(value);
      setSaved(true);
    } catch (err: unknown) {
      setError(message(err));
    } finally {
      setSaving(false);
    }
  }
  const status = (
    <>
      {error && <p className="text-xs text-accent">Could not save ({error}).</p>}
      {saved && <p className="text-xs text-text-secondary">Saved.</p>}
    </>
  );
  return { save, saving, status, touched: () => setSaved(false) };
}

// --- Default note folders -----------------------------------------------------------

const FOLDER_DEFAULTS: SpaceDefaultFolders = { quick_notes: "Inbox", meeting_notes: "Meetings" };
type FolderTreeNode = { path: string; folders: FolderTreeNode[] };
const flattenFolders = (node: FolderTreeNode): string[] => node.folders.flatMap((f) => [f.path, ...flattenFolders(f)]);
const TOP_LEVEL = "__top__";
const CUSTOM = "__custom__";

/** One folder choice: the space's folders in a select, the built-in default, the top level, or a typed path. */
function FolderChoice({ label, hint, value, fallback, folders, onChange }: { label: string; hint: string; value: string; fallback: string; folders: string[] | null; onChange: (value: string) => void }) {
  const known = value === "" || value === fallback || (folders ?? []).includes(value);
  // Typing a path is the user's choice, or what a saved folder that isn't in the tree needs (judged once the tree has loaded).
  const [chosenCustom, setCustom] = useState(false);
  const custom = chosenCustom || (folders !== null && !known);
  const selected = custom ? CUSTOM : value === "" ? TOP_LEVEL : value;
  const options = [...new Set([fallback, ...(folders ?? []), ...(custom ? [] : [value])])].filter(Boolean);
  const missing = value !== "" && folders !== null && !folders.includes(value);
  return (
    <div className="flex flex-col gap-1.5" data-testid={`folder-choice-${label}`}>
      <span className="text-[13px] font-semibold tracking-[0.08em] text-text-muted">{label.toUpperCase()}</span>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={label}
          className="field !w-72 font-mono text-[13px]"
          value={selected}
          onChange={(e) => {
            const next = e.target.value;
            if (next === CUSTOM) {
              setCustom(true);
              return;
            }
            setCustom(false);
            onChange(next === TOP_LEVEL ? "" : next);
          }}
        >
          <option value={TOP_LEVEL}>Top level (content/)</option>
          {options.map((path) => (
            <option key={path} value={path}>
              {path}
              {path === fallback ? " (default)" : ""}
            </option>
          ))}
          <option value={CUSTOM}>Custom folder…</option>
        </select>
        {custom && (
          <input
            aria-label={`${label} custom path`}
            className="field w-64 font-mono text-[13px]"
            value={value}
            placeholder="Projects/Notes-in"
            maxLength={200}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
        {value !== fallback && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setCustom(false);
              onChange(fallback);
            }}
          >
            Reset
          </button>
        )}
      </div>
      <p className="text-[13px] text-text-muted">
        {hint}
        {missing && <span className="ml-1 text-text-secondary">Will be created automatically on first note.</span>}
      </p>
    </div>
  );
}

/**
 * Where the mobile companion puts new notes: Quick notes (the brass create button's first choice) and Meeting minutes.
 * Each is a folder of the space's content tree, made when its first note is written.
 */
function DefaultFoldersEditor({ space, onSave }: { space: Space; onSave: (folders: SpaceDefaultFolders) => Promise<unknown> }) {
  const saved = { ...FOLDER_DEFAULTS, ...space.default_folders };
  const [folders, setFolders] = useState<SpaceDefaultFolders>(saved);
  const [tree, setTree] = useState<string[] | null>(null);
  const { save, saving, status, touched } = useSaver(onSave);
  const dirty = folders.quick_notes !== saved.quick_notes || folders.meeting_notes !== saved.meeting_notes;

  useEffect(() => {
    const controller = new AbortController();
    getJson<{ content: FolderTreeNode }>(`/api/tree?space_id=${space.id}`, controller.signal)
      .then((t) => setTree(flattenFolders(t.content)))
      .catch(() => setTree([]));
    return () => controller.abort();
  }, [space.id]);

  const set = (key: keyof SpaceDefaultFolders) => (value: string) => {
    touched();
    setFolders((cur) => ({ ...cur, [key]: value }));
  };

  return (
    <section id="default-folders" className="panel flex flex-col gap-3" aria-label="Default note folders">
      <div>
        <h2 className="text-base font-semibold">Default Note Folders</h2>
        <p className="mt-1 text-[15px] text-text-muted">Where notes made from the mobile companion go. A folder that doesn’t exist yet is created with its first note.</p>
      </div>
      <FolderChoice label="Quick notes folder" hint="Quick notes start blank and are saved here." value={folders.quick_notes} fallback={FOLDER_DEFAULTS.quick_notes} folders={tree} onChange={set("quick_notes")} />
      <FolderChoice label="Meeting minutes folder" hint="Meeting minutes with a recording are saved here." value={folders.meeting_notes} fallback={FOLDER_DEFAULTS.meeting_notes} folders={tree} onChange={set("meeting_notes")} />
      {status}
      <div className="flex gap-2">
        <button type="button" className="btn-primary" disabled={!dirty || saving} onClick={() => save({ quick_notes: folders.quick_notes.trim().replace(/^\/+|\/+$/g, ""), meeting_notes: folders.meeting_notes.trim().replace(/^\/+|\/+$/g, "") })}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </section>
  );
}

// --- RAG local folders --------------------------------------------------------------

/**
 * The local folders (drives, network shares) the Co-pilot searches for this space's design data: listed in its prompt,
 * to read with its local file tools. A folder is checked to exist on the backend's machine before it's added; adding
 * or removing one saves at once.
 */
function RagFoldersEditor({ space, onSave }: { space: Space; onSave: (folders: string[]) => Promise<unknown> }) {
  const folders = space.rag_folders ?? [];
  const [path, setPath] = useState("");
  const [checking, setChecking] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  const { save, saving, status, touched } = useSaver(onSave);
  // Run from Win+R or PowerShell, it fetches the installer in memory, so Smart App Control has no downloaded file to block.
  const setupCommand = `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm '${window.location.origin}/api/local-files/protocol-installer.ps1' | iex"`;

  async function copySetupCommand() {
    setCopied(await copyText(setupCommand));
    window.setTimeout(() => setCopied(null), 2000);
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    const folder = path.trim();
    if (!folder || checking || saving) return;
    touched();
    setInvalid(null);
    if (folders.some((f) => f.toLowerCase() === folder.toLowerCase())) return setInvalid("That folder is already in the list.");
    setChecking(true);
    const check = await checkLocalFile(folder);
    setChecking(false);
    if (!check.exists) return setInvalid(check.error ?? `No folder at ${folder}.`);
    if (check.type === "file") return setInvalid(`${folder} is a file, not a folder.`);
    await save([...folders, folder]);
    setPath("");
  }

  return (
    <section className="panel flex flex-col gap-3" aria-label="RAG local folders">
      <div>
        <h2 className="text-base font-semibold">RAG Local Folders</h2>
        <p className="mt-1 text-[15px] text-text-muted">
          Folders on this computer or the network the Co-pilot searches and reads when you ask about design data,
          specifications, vessels and engineering files in this space.
        </p>
      </div>
      {folders.length === 0 ? (
        <p className="text-[15px] text-text-muted">No folders yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border-default/60 rounded-lg border border-border-default">
          {folders.map((folder) => (
            <li key={folder} className="flex items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-[13px]" title={folder}>
                {folder}
              </span>
              <button
                type="button"
                className="btn min-h-8 !text-xs"
                disabled={saving}
                onClick={() => {
                  setInvalid(null);
                  void save(folders.filter((f) => f !== folder));
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} className="flex items-end gap-2 border-t border-border-default pt-3">
        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-[13px] font-semibold tracking-[0.08em] text-text-muted">FOLDER PATH</span>
          <input
            value={path}
            onChange={(e) => {
              setPath(e.target.value);
              setInvalid(null);
            }}
            placeholder="e.g. O:\Lawrences Files or \\server\share"
            className="field py-1.5 font-mono"
          />
        </label>
        <button type="submit" className="btn min-h-9" disabled={!path.trim() || checking || saving}>
          {checking ? "Checking…" : "Add folder"}
        </button>
      </form>
      {invalid && <p className="text-xs text-accent">{invalid}</p>}
      {status}
      <div className="flex flex-col gap-2 border-t border-border-default pt-3">
        <div className="flex items-center gap-3">
          <p className="flex-1 text-[13px] text-text-muted">
            On another Windows PC, copy this command, press <kbd className="font-semibold">Win + R</kbd> (or open
            PowerShell), paste it, and press Enter once so clicked file and folder links open straight from its mapped
            network drive (bypasses Smart App Control).
          </p>
          <button type="button" className="btn min-h-8 !text-xs" onClick={() => void copySetupCommand()}>
            {copied === null ? "Copy Setup Command" : copied ? "Copied!" : "Copy failed"}
          </button>
        </div>
        <code className="block select-all break-all rounded-lg border border-border-default px-3 py-2 font-mono text-[12px]">
          {setupCommand}
        </code>
        <p className="text-[13px] text-text-muted">
          Or{" "}
          <a href="/api/local-files/protocol-installer" download="install-copilot-open.bat" className="underline">
            download the Windows Link Opener (.bat)
          </a>{" "}
          if Smart App Control is off.
        </p>
      </div>
    </section>
  );
}

// --- MCP servers --------------------------------------------------------------------

const DEFAULT_CAD_RULES_NOTE = "CAD Rules/Autodesk Inventor CAD Rules.md";

const DEFAULT_INVENTOR_VAULT: InventorVaultMcpSettings = {
  enabled: true,
  use_vault: true,
  vault_folder: null,
  inventor_working_folder: null,
  rules_note_path: DEFAULT_CAD_RULES_NOTE,
};

type InventorDocStatus = {
  path: string;
  name: string;
  type: string;
  dirty: boolean;
  read_only: boolean;
  active: boolean;
};

// GET /api/cad/status?space_id= (see CadStatusResponse in backend/schemas.py).
type CadStatusResponse = {
  inventor: {
    ok?: boolean;
    running?: boolean;
    modal_dialog_blocking?: boolean;
    version?: string;
    active_project_folder?: string | null;
    documents?: InventorDocStatus[];
    error?: string;
  };
  vault: {
    ok?: boolean;
    connected?: boolean;
    skipped?: boolean;
    auth_source?: string;
    server?: string;
    vault_name?: string;
    user_name?: string;
    local_root?: string | null;
    local_root_exists?: boolean;
    reason?: string;
    error?: string;
  };
  bridge_built: boolean;
  addin_installed: boolean;
  settings: InventorVaultMcpSettings;
  working_folder: string | null;
  working_folder_exists: boolean;
  rules_note_exists: boolean;
};

type InstallAddinResponse = {
  ok: boolean;
  manifest: string;
  restart_inventor: boolean;
};

type EnsureRulesNoteResponse = {
  path: string;
  created: boolean;
  mcp_settings: SpaceMcpSettings;
};

type NoteListItem = { path: string; title?: string };

function vaultSourceBadge(vault: CadStatusResponse["vault"]): { label: string; dot: string; tone: string } {
  if (vault.auth_source === "inventor_addin") {
    return {
      label: "Inventor Add-in",
      dot: "bg-project-p5002",
      tone: "border-project-p5002/45 bg-project-p5002/10 text-project-p5002",
    };
  }
  if (vault.auth_source === "standalone_vdf") {
    return {
      label: "Standalone VDF",
      dot: "bg-project-p5002",
      tone: "border-project-p5002/45 bg-project-p5002/10 text-project-p5002",
    };
  }
  return {
    label: "Local Workspace",
    dot: vault.local_root_exists === false ? "bg-project-neutral" : "bg-accent",
    tone:
      vault.local_root_exists === false
        ? "border-border-light bg-surface-raised text-text-muted"
        : "border-accent/45 bg-accent/10 text-accent-soft",
  };
}

/**
 * The space's connections to external MCP servers: each connector is a card that can be switched on or off and
 * pointed at this space's own folders and notes. Opened from `#mcp-servers` (or the older `#cad-vault`).
 */
function McpServersSection({ space }: { space: Space }) {
  return (
    <section id="mcp-servers" className="panel flex scroll-mt-4 flex-col gap-4" aria-label="MCP servers">
      <div>
        <h2 className="text-base font-semibold">MCP servers</h2>
        <p className="mt-1 text-[15px] text-text-muted">
          External tools the Co-pilot can reach through the Model Context Protocol in this space. Switch each connector
          on or off and point it at this space&apos;s own folders and notes.
        </p>
      </div>
      <InventorVaultCard space={space} />
    </section>
  );
}

/**
 * The `Autodesk Inventor & Vault link` connector: which folder the CAD tools work in (a Vault working folder, or an
 * Inventor working folder without Vault), live Inventor / Vault status, and the note CAD rule proposals go to.
 * Every change saves the space's `mcp_settings` at once and re-checks `/api/cad/status`.
 */
function InventorVaultCard({ space }: { space: Space }) {
  const { updateSpace, refreshTree } = useSpace();
  const settings: InventorVaultMcpSettings = { ...DEFAULT_INVENTOR_VAULT, ...space.mcp_settings?.inventor_vault };
  const folderKey = settings.use_vault ? "vault_folder" : "inventor_working_folder";
  const savedFolder = settings[folderKey] ?? "";
  const rulesNotePath = settings.rules_note_path || DEFAULT_CAD_RULES_NOTE;

  const [status, setStatus] = useState<CadStatusResponse | null>(null);
  const [notes, setNotes] = useState<NoteListItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [folderDraft, setFolderDraft] = useState(savedFolder);
  const [folderChecking, setFolderChecking] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [folderSaved, setFolderSaved] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickHint, setPickHint] = useState<string | null>(null);

  const [installing, setInstalling] = useState(false);
  const [installResult, setInstallResult] = useState<InstallAddinResponse | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  const [ensuring, setEnsuring] = useState(false);
  const [ensureResult, setEnsureResult] = useState<EnsureRulesNoteResponse | null>(null);
  const [ensureError, setEnsureError] = useState<string | null>(null);

  async function loadStatus(signal?: AbortSignal) {
    setLoading(true);
    setLoadError(null);
    try {
      const cadStatus = await getJson<CadStatusResponse>(`/api/cad/status?space_id=${space.id}`, signal);
      if (!signal?.aborted) setStatus(cadStatus);
    } catch (err: unknown) {
      if (!signal?.aborted) setLoadError(message(err));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  async function loadNotes(signal?: AbortSignal) {
    const list = await getJson<NoteListItem[]>(`/api/notes?space_id=${space.id}`, signal).catch(() => null);
    if (list && !signal?.aborted) setNotes(list);
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadStatus(controller.signal);
    void loadNotes(controller.signal);
    return () => controller.abort();
  }, [space.id]);

  // The folder field follows the saved folder of the selected mode.
  useEffect(() => {
    setFolderDraft(savedFolder);
    setFolderError(null);
    setPickHint(null);
  }, [savedFolder, settings.use_vault]);

  /** Save a change to this connector (keeping the space's other MCP connectors), then re-check the live status. */
  async function save(changes: Partial<InventorVaultMcpSettings>): Promise<boolean> {
    setSaving(true);
    setSaveError(null);
    try {
      await updateSpace(space.id, { mcp_settings: { ...space.mcp_settings, inventor_vault: { ...settings, ...changes } } });
      void loadStatus();
      return true;
    } catch (err: unknown) {
      setSaveError(message(err));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveFolder(event: FormEvent) {
    event.preventDefault();
    const folder = folderDraft.trim();
    if (!folder || folderChecking || saving) return;
    setFolderError(null);
    setFolderSaved(false);
    setFolderChecking(true);
    const check = await checkLocalFile(folder);
    setFolderChecking(false);
    if (!check.exists) return setFolderError(check.error ?? `No folder at ${folder}.`);
    if (check.type === "file") return setFolderError(`${folder} is a file, not a folder.`);
    if (await save({ [folderKey]: folder })) setFolderSaved(true);
  }

  async function clearFolder() {
    setFolderError(null);
    setFolderSaved(false);
    await save({ [folderKey]: null });
  }

  async function browseFolder() {
    if (picking) return;
    setPicking(true);
    setFolderError(null);
    setPickHint(null);
    try {
      const res = await fetch("/api/local-files/pick-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          initial_path: folderDraft.trim() || null,
          title: settings.use_vault ? "Choose your Vault working folder" : "Choose your Inventor working folder",
        }),
      });
      if (res.status === 403) {
        setPickHint("The folder picker only opens on the computer running Daily Copilot. Type or paste the folder path instead.");
        return;
      }
      if (!res.ok) throw new Error(await errorDetail(res));
      const picked: { path: string | null } = await res.json();
      if (picked.path) {
        setFolderDraft(picked.path);
        setFolderSaved(false);
      }
    } catch (err: unknown) {
      setFolderError(`Could not open the folder picker (${message(err)}).`);
    } finally {
      setPicking(false);
    }
  }

  async function handleInstallAddin() {
    if (installing) return;
    setInstalling(true);
    setInstallError(null);
    setInstallResult(null);
    try {
      setInstallResult(await sendJson<InstallAddinResponse>("POST", "/api/cad/install-addin"));
      await loadStatus();
    } catch (err: unknown) {
      setInstallError(message(err));
    } finally {
      setInstalling(false);
    }
  }

  async function ensureRulesNote() {
    if (ensuring) return;
    setEnsuring(true);
    setEnsureError(null);
    setEnsureResult(null);
    try {
      const res = await sendJson<EnsureRulesNoteResponse>("POST", "/api/cad/ensure-rules-note", { space_id: space.id });
      // The backend linked the note; bring the space's settings up to date without changing anything else.
      await updateSpace(space.id, { mcp_settings: res.mcp_settings });
      setEnsureResult(res);
      refreshTree();
      await Promise.all([loadNotes(), loadStatus()]);
    } catch (err: unknown) {
      setEnsureError(message(err));
    } finally {
      setEnsuring(false);
    }
  }

  const inventor = status?.inventor;
  const vault = status?.vault;
  const openDocs = inventor?.documents ?? [];
  const dirtyDocs = openDocs.filter((d) => d.dirty);
  const vaultBadge = vault && !vault.skipped ? vaultSourceBadge(vault) : null;
  const activeProject = inventor?.active_project_folder?.trim() ?? "";
  const showProjectFill = activeProject !== "" && activeProject.toLowerCase() !== folderDraft.trim().toLowerCase();
  const noteList = [...(notes ?? [])].sort((a, b) => a.path.localeCompare(b.path));
  const linkedMissing = !noteList.some((n) => n.path === rulesNotePath) || status?.rules_note_exists === false;
  const showCreate = notes !== null && (!noteList.some((n) => n.path === DEFAULT_CAD_RULES_NOTE) || status?.rules_note_exists === false);
  const folderMissing = status !== null && !!status.working_folder && status.working_folder_exists === false && savedFolder !== "";

  return (
    <div
      data-testid="mcp-card-inventor-vault"
      className="flex flex-col gap-4 rounded-xl border border-border-default bg-surface-raised/60 p-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent/40 bg-accent/10">
          <CadSectionCubeIcon />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold text-text-primary">Autodesk Inventor &amp; Vault link</h3>
          <p className="mt-0.5 text-[13px] text-text-muted">
            Inventor 2025 and Vault Basic 2025 tools for Co-pilot CAD mode in this space.
          </p>
          {settings.enabled && status && (
            <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Connection status">
              {inventor?.modal_dialog_blocking ? (
                <span className="chip border-accent/50 bg-accent/15 !py-0.5 !text-[11px] text-accent-soft">
                  <span className="h-2 w-2 rounded-full bg-accent" />
                  Inventor: dialog open
                </span>
              ) : inventor?.running ? (
                <span className="chip border-project-p5002/45 bg-project-p5002/10 !py-0.5 !text-[11px] text-project-p5002">
                  <span className="h-2 w-2 rounded-full bg-project-p5002" />
                  Inventor running
                </span>
              ) : (
                <span className="chip !py-0.5 !text-[11px]">
                  <span className="h-2 w-2 rounded-full bg-project-neutral" />
                  Inventor closed
                </span>
              )}
              {settings.use_vault ? (
                vault?.connected ? (
                  <span className="chip border-project-p5002/45 bg-project-p5002/10 !py-0.5 !text-[11px] text-project-p5002">
                    <span className="h-2 w-2 rounded-full bg-project-p5002" />
                    Vault connected
                  </span>
                ) : (
                  <span className="chip !py-0.5 !text-[11px]">
                    <span className="h-2 w-2 rounded-full bg-project-neutral" />
                    Vault offline
                  </span>
                )
              ) : (
                <span className="chip !py-0.5 !text-[11px] text-text-muted">No Vault</span>
              )}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <button
            type="button"
            role="switch"
            data-testid="mcp-inventor-enabled"
            aria-checked={settings.enabled}
            aria-label="Autodesk Inventor & Vault link enabled"
            disabled={saving}
            onClick={() => void save({ enabled: !settings.enabled })}
            className="flex items-center gap-2 text-xs text-text-secondary disabled:opacity-50"
          >
            <span className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${settings.enabled ? "bg-accent" : "bg-surface-hover"}`}>
              <span
                className={`absolute top-0.5 h-3 w-3 rounded-full bg-text-primary transition-[left] ${settings.enabled ? "left-3.5" : "left-0.5"}`}
              />
            </span>
            {settings.enabled ? "On" : "Off"}
          </button>
          <button
            type="button"
            className="btn min-h-8 !px-2.5 !text-xs"
            disabled={loading}
            onClick={() => void Promise.all([loadStatus(), loadNotes()])}
          >
            {loading ? "Checking…" : "Refresh"}
          </button>
        </div>
      </div>

      {saveError && <p className="text-xs text-accent">Could not save ({saveError}).</p>}

      {!settings.enabled ? (
        <p className="rounded-lg border border-dashed border-border-default px-3 py-2 text-[13px] text-text-muted">
          Switched off for this space: Co-pilot CAD mode won&apos;t use Inventor or Vault tools until you switch it back on.
        </p>
      ) : (
        <>
          {/* Workspace directory */}
          <div className="flex flex-col gap-2.5 border-t border-border-default pt-3.5">
            <span className="text-[13px] font-semibold tracking-[0.08em] text-text-muted">WORKSPACE DIRECTORY</span>
            <div
              role="group"
              aria-label="Workspace directory mode"
              data-testid="cad-workspace-mode"
              className="inline-flex w-fit rounded-lg border border-border-default bg-background/60 p-0.5"
            >
              {(
                [
                  [true, "Vault directory"],
                  [false, "Inventor working folder (no Vault)"],
                ] as const
              ).map(([useVault, label]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={settings.use_vault === useVault}
                  disabled={saving}
                  onClick={() => {
                    if (settings.use_vault === useVault) return;
                    setFolderSaved(false);
                    void save({ use_vault: useVault });
                  }}
                  className={`rounded-md px-3 py-1 text-xs transition-colors disabled:cursor-not-allowed ${
                    settings.use_vault === useVault
                      ? "border border-accent/60 bg-accent/15 font-semibold text-accent-soft"
                      : "border border-transparent font-medium text-text-secondary hover:text-text-primary"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <form onSubmit={saveFolder} className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-[16rem] flex-1 flex-col gap-1.5">
                <span className="text-xs text-text-muted">
                  {settings.use_vault ? "Local Vault working folder" : "Folder of CAD files Inventor works in"}
                </span>
                <input
                  data-testid="cad-working-folder-input"
                  value={folderDraft}
                  onChange={(e) => {
                    setFolderDraft(e.target.value);
                    setFolderError(null);
                    setFolderSaved(false);
                  }}
                  placeholder={settings.use_vault ? "e.g. C:\\VaultWorkspace" : "e.g. C:\\InventorProjects"}
                  className="field py-1.5 font-mono"
                />
              </label>
              <button
                type="button"
                data-testid="browse-cad-folder"
                className="btn min-h-9"
                disabled={picking}
                onClick={() => void browseFolder()}
              >
                {picking ? "Opening…" : "Browse…"}
              </button>
              <button
                type="submit"
                data-testid="save-cad-folder"
                className="btn-primary min-h-9"
                disabled={!folderDraft.trim() || folderDraft.trim() === savedFolder || folderChecking || saving}
              >
                {folderChecking ? "Checking…" : "Save"}
              </button>
              {savedFolder && (
                <button type="button" className="btn min-h-9" disabled={saving} onClick={() => void clearFolder()}>
                  Clear
                </button>
              )}
            </form>
            {showProjectFill && (
              <button
                type="button"
                data-testid="use-inventor-project-folder"
                className="flex w-fit items-center gap-1.5 rounded-md border border-dashed border-border-strong px-2.5 py-1 text-xs text-text-secondary hover:border-accent/60 hover:text-text-primary"
                onClick={() => {
                  setFolderDraft(activeProject);
                  setFolderError(null);
                  setFolderSaved(false);
                }}
                title={activeProject}
              >
                <span>Use active Inventor project folder</span>
                <span className="max-w-[18rem] truncate font-mono text-[11px] text-text-muted">{activeProject}</span>
              </button>
            )}
            {pickHint && <p className="text-xs text-text-muted">{pickHint}</p>}
            {folderError && <p className="text-xs text-accent">{folderError}</p>}
            {folderSaved && !folderError && <p className="text-xs text-text-secondary">Saved.</p>}
            {folderMissing && (
              <p className="text-xs text-accent">The saved folder {status?.working_folder} isn&apos;t reachable from this computer.</p>
            )}
            {!savedFolder && !folderError && (
              <p className="text-xs text-text-muted">
                No folder set yet: CAD tools can still inspect open Inventor documents and files you name in chat.
              </p>
            )}
          </div>

          {/* Live connection status */}
          <div className="flex flex-col gap-2.5 border-t border-border-default pt-3.5">
            <span className="text-[13px] font-semibold tracking-[0.08em] text-text-muted">LIVE CONNECTION STATUS</span>
            {loadError && <p className="text-xs text-accent">Could not check Inventor &amp; Vault status ({loadError}).</p>}
            {loading && !status && !loadError && <p className="text-[13px] text-text-muted">Checking Inventor &amp; Vault status…</p>}
            {status && (
              <div className={`grid gap-3 ${settings.use_vault ? "md:grid-cols-2" : ""}`}>
                {/* Inventor 2025 */}
                <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border-default bg-surface-panel/70 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold tracking-[0.06em] text-text-primary">AUTODESK INVENTOR 2025</span>
                      {inventor?.version && <span className="font-mono text-xs text-text-muted">{inventor.version}</span>}
                    </div>
                    {inventor?.modal_dialog_blocking ? (
                      <span className="chip border-accent/50 bg-accent/15 text-accent-soft">
                        <span className="h-2 w-2 rounded-full bg-accent" />
                        Modal dialog open
                      </span>
                    ) : inventor?.running ? (
                      <span className="chip border-project-p5002/45 bg-project-p5002/10 text-project-p5002">
                        <span className="h-2 w-2 rounded-full bg-project-p5002" />
                        Running
                      </span>
                    ) : (
                      <span className="chip">
                        <span className="h-2 w-2 rounded-full bg-project-neutral" />
                        Closed
                      </span>
                    )}
                  </div>
                  {inventor?.modal_dialog_blocking && (
                    <p className="rounded-md border border-accent/45 bg-accent/10 px-2.5 py-1.5 text-xs text-accent-soft">
                      A modal dialog is open in Inventor. Dismiss it in Inventor before running live feature inspection or COM
                      scripts.
                    </p>
                  )}
                  {inventor?.error && !inventor.modal_dialog_blocking && <p className="text-xs text-accent">{inventor.error}</p>}
                  {inventor?.running ? (
                    openDocs.length === 0 ? (
                      <p className="text-xs text-text-muted">No visible CAD documents currently open.</p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                          <span>
                            {openDocs.length} open document{openDocs.length === 1 ? "" : "s"}
                          </span>
                          {dirtyDocs.length > 0 && (
                            <span className="font-medium text-accent-soft">
                              · {dirtyDocs.length} unsaved{settings.use_vault ? " (save in Inventor before Vault check-in)" : ""}
                            </span>
                          )}
                        </div>
                        <ul className="divide-y divide-border-default/60 rounded-md border border-border-default bg-background/70">
                          {openDocs.map((doc) => (
                            <li key={doc.path || doc.name} className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-xs">
                              <span className="min-w-0 flex-1 truncate font-mono text-text-primary" title={doc.path}>
                                {doc.name}
                              </span>
                              <span className="font-mono text-[11px] uppercase text-text-muted">{doc.type}</span>
                              {doc.active && (
                                <span className="rounded border border-accent/45 bg-accent/15 px-1.5 py-px font-mono text-[10px] font-medium text-accent-soft">
                                  Active
                                </span>
                              )}
                              {doc.dirty && (
                                <span className="rounded border border-accent/55 bg-accent/15 px-1.5 py-px text-[11px] font-medium text-accent-soft">
                                  Unsaved
                                </span>
                              )}
                              {doc.read_only && (
                                <span className="rounded border border-border-default bg-surface-raised px-1.5 py-px text-[11px] text-text-muted">
                                  Read-only
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )
                  ) : (
                    <p className="text-xs text-text-muted">
                      Inventor is not running. Headless ApprenticeServer inspection still works in CAD mode.
                    </p>
                  )}
                </div>

                {/* Vault Basic 2025 */}
                {settings.use_vault ? (
                  <div className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border-default bg-surface-panel/70 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold tracking-[0.06em] text-text-primary">AUTODESK VAULT BASIC 2025</span>
                      {vaultBadge && (
                        <span className={`chip ${vaultBadge.tone}`}>
                          <span className={`h-2 w-2 rounded-full ${vaultBadge.dot}`} />
                          {vaultBadge.label}
                        </span>
                      )}
                    </div>
                    <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                      {vault?.connected && vault.server && (
                        <>
                          <dt className="text-text-muted">Vault server</dt>
                          <dd className="truncate font-mono text-text-primary">
                            {vault.server}
                            {vault.vault_name ? ` / ${vault.vault_name}` : ""}
                          </dd>
                        </>
                      )}
                      {vault?.connected && vault.user_name && (
                        <>
                          <dt className="text-text-muted">Signed in as</dt>
                          <dd className="truncate font-mono text-text-primary">{vault.user_name}</dd>
                        </>
                      )}
                      {vault?.local_root && (
                        <>
                          <dt className="text-text-muted">Working folder</dt>
                          <dd className="truncate font-mono text-text-secondary" title={vault.local_root}>
                            {vault.local_root}
                            {vault.local_root_exists === false && <span className="ml-1.5 font-sans text-accent">(not found)</span>}
                          </dd>
                        </>
                      )}
                      <dt className="text-text-muted">Bridge add-in</dt>
                      <dd className="flex flex-wrap items-center gap-x-2 text-text-secondary">
                        <span>{status.addin_installed ? "Installed for Inventor 2025" : "Not installed"}</span>
                        <span className="text-text-muted">·</span>
                        <span className="text-text-muted">{status.bridge_built ? "Bridge compiled" : "Builds on first use"}</span>
                      </dd>
                    </dl>
                    {(vault?.reason || vault?.error) && !vault?.connected && (
                      <p className="text-xs text-text-muted">{vault.error || vault.reason}</p>
                    )}
                    {!status.addin_installed && (
                      <div className="flex flex-col gap-1.5 border-t border-border-default pt-2.5">
                        <button
                          type="button"
                          data-testid="install-inventor-addin"
                          className="btn-primary w-fit !min-h-8 !px-3 !text-xs"
                          disabled={installing}
                          onClick={() => void handleInstallAddin()}
                        >
                          {installing ? "Installing…" : "Install Inventor Bridge Add-in"}
                        </button>
                        <span className="text-xs text-text-muted">
                          Shares Inventor&apos;s active Vault Basic sign-in without storing a separate Vault password.
                        </span>
                      </div>
                    )}
                    {installResult && (
                      <p className="rounded-md border border-project-p5002/40 bg-project-p5002/10 px-2.5 py-1.5 text-xs text-text-primary">
                        Installed add-in manifest at <span className="break-all font-mono">{installResult.manifest}</span>.
                        {installResult.restart_inventor && " Restart Inventor 2025 once to load the bridge add-in."}
                      </p>
                    )}
                    {installError && <p className="text-xs text-accent">Could not install add-in ({installError}).</p>}
                  </div>
                ) : (
                  <p
                    data-testid="cad-no-vault-note"
                    className="rounded-lg border border-dashed border-border-default px-3 py-2 text-xs text-text-muted"
                  >
                    Inventor working folder mode: CAD files are read straight from the folder above, and Vault check-out /
                    check-in is bypassed.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* CAD rules note */}
          <div className="flex flex-col gap-2.5 border-t border-border-default pt-3.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-[13px] font-semibold tracking-[0.08em] text-text-muted">CAD RULES NOTE</span>
              <span className="text-xs text-text-muted">Where CAD rule proposals from chat are written.</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                data-testid="cad-rules-note-select"
                aria-label="CAD rules note"
                value={rulesNotePath}
                disabled={saving || notes === null}
                onChange={(e) => {
                  setEnsureResult(null);
                  void save({ rules_note_path: e.target.value });
                }}
                className="field min-w-[16rem] flex-1 py-1.5 font-mono text-[13px]"
              >
                {linkedMissing && <option value={rulesNotePath}>{rulesNotePath} (not created yet)</option>}
                {noteList.map((note) => (
                  <option key={note.path} value={note.path}>
                    {note.path}
                  </option>
                ))}
              </select>
              {status?.rules_note_exists && (
                <Link
                  data-testid="open-cad-rules-note"
                  to={notePath(space.id, rulesNotePath)}
                  className="btn min-h-9 !text-xs"
                >
                  Open note
                </Link>
              )}
            </div>
            {showCreate && (
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  data-testid="ensure-cad-rules-note"
                  className="btn !min-h-8 !px-3 !text-xs"
                  disabled={ensuring}
                  onClick={() => void ensureRulesNote()}
                >
                  {ensuring ? "Creating…" : 'Create "Autodesk Inventor CAD Rules" note'}
                </button>
                <span className="text-xs text-text-muted">
                  Adds <span className="font-mono text-text-secondary">{DEFAULT_CAD_RULES_NOTE}</span> as Reference Data and
                  links it.
                </span>
              </div>
            )}
            {ensureResult && (
              <p className="rounded-md border border-project-p5002/40 bg-project-p5002/10 px-2.5 py-1.5 text-xs text-text-primary">
                {ensureResult.created ? "Created and linked " : "Linked "}
                <span className="font-mono">{ensureResult.path}</span>.
              </p>
            )}
            {ensureError && <p className="text-xs text-accent">Could not create the CAD rules note ({ensureError}).</p>}
          </div>
        </>
      )}
    </div>
  );
}

function CadSectionCubeIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
      className="shrink-0 text-accent"
      aria-hidden
    >
      <polygon points="8,1.5 14,5 8,8.5 2,5" fill="currentColor" fillOpacity="0.25" />
      <path d="M2 5v6l6 3.5 6-3.5V5" />
      <path d="M8 8.5v6" />
    </svg>
  );
}

// --- Status flow --------------------------------------------------------------------

/** A move in the matrix: forbidden, allowed, or allowed but asking for a comment (see StatusChangeDialog). */
type Move = "blocked" | "allowed" | "comment";
type Matrix = Record<TaskStatus, Partial<Record<TaskStatus, Move>>>;

const NEXT_MOVE: Record<Move, Move> = { blocked: "allowed", allowed: "comment", comment: "blocked" };
const MOVE_LABELS: Record<Move, string> = { blocked: "not allowed", allowed: "allowed", comment: "allowed, asks for a comment" };

function matrixOf(flow: StatusFlow | null): Matrix {
  return Object.fromEntries(
    STATUSES.map((from) => {
      const targets = flow?.[from];
      const moves = STATUSES.filter((to) => to !== from).map((to) => {
        const move: Move = !targets ? "allowed" : !(to in targets) ? "blocked" : targets[to] ? "comment" : "allowed";
        return [to, move];
      });
      return [from, Object.fromEntries(moves)];
    }),
  ) as Matrix;
}

/**
 * The flow to store: a status that may move anywhere without a comment is left out (unrestricted); `null` when
 * nothing is restricted or asks for a comment.
 */
function flowOf(matrix: Matrix): StatusFlow | null {
  const flow: StatusFlow = {};
  for (const from of STATUSES) {
    const moves = STATUSES.filter((to) => to !== from).map((to) => [to, matrix[from][to] ?? "allowed"] as const);
    if (moves.every(([, move]) => move === "allowed")) continue;
    flow[from] = Object.fromEntries(moves.filter(([, move]) => move !== "blocked").map(([to, move]) => [to, move === "comment"]));
  }
  return Object.keys(flow).length ? flow : null;
}

function StatusFlowEditor({ space, onSave }: { space: Space; onSave: (flow: StatusFlow | null) => Promise<unknown> }) {
  const [matrix, setMatrix] = useState(() => matrixOf(space.status_flow));
  const { save, saving, status, touched } = useSaver(onSave);
  const dirty = JSON.stringify(flowOf(matrix)) !== JSON.stringify(flowOf(matrixOf(space.status_flow)));

  function cycle(from: TaskStatus, to: TaskStatus) {
    touched();
    setMatrix((prev) => ({ ...prev, [from]: { ...prev[from], [to]: NEXT_MOVE[prev[from][to] ?? "allowed"] } }));
  }

  return (
    <section className="panel flex flex-col gap-3" aria-label="Status flow">
      <div>
        <h2 className="text-base font-semibold">Status flow</h2>
        <p className="mt-1 text-[15px] text-text-muted">
          Which statuses a task may move to from each status. Click a cell to cycle it: allowed (✓), allowed but asking
          for a comment (✓ 💬), not allowed (blank). Status pickers only offer the allowed moves, and only moves marked 💬
          ask for a comment.
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="text-[13px]">
          <thead>
            <tr className="text-text-muted">
              <th className="px-2 py-1.5 text-left font-medium">From ↓ / to →</th>
              {STATUSES.map((to) => (
                <th key={to} className="px-2 py-1.5 text-center font-medium">
                  {STATUS_LABELS[to]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border-default/60">
            {STATUSES.map((from) => (
              <tr key={from}>
                <th scope="row" className="whitespace-nowrap px-2 py-1.5 text-left font-medium text-text-secondary">
                  {STATUS_LABELS[from]}
                </th>
                {STATUSES.map((to) => {
                  if (from === to) {
                    return (
                      <td key={to} className="px-2 py-1.5 text-center">
                        <span className="text-text-muted">—</span>
                      </td>
                    );
                  }
                  const move = matrix[from][to] ?? "allowed";
                  const label = `${STATUS_LABELS[from]} → ${STATUS_LABELS[to]}: ${MOVE_LABELS[move]}`;
                  return (
                    <td key={to} className="px-1 py-1 text-center">
                      <button
                        type="button"
                        aria-label={label}
                        title={`${label} (click to change)`}
                        data-move={move}
                        onClick={() => cycle(from, to)}
                        className={`inline-flex h-7 min-w-11 items-center justify-center gap-0.5 rounded-md border px-1.5 ${
                          move === "blocked"
                            ? "border-border-default text-text-muted hover:border-border-strong"
                            : "border-accent/50 bg-accent/10 text-text-primary hover:border-accent"
                        }`}
                      >
                        {move !== "blocked" && <span aria-hidden>✓</span>}
                        {move === "comment" && <span aria-hidden>💬</span>}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {status}
      <div className="flex gap-2">
        <button type="button" className="btn-primary" disabled={!dirty || saving} onClick={() => save(flowOf(matrix))}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            touched();
            setMatrix(matrixOf(null));
          }}
        >
          Allow every move
        </button>
      </div>
    </section>
  );
}

// --- Status colours ----------------------------------------------------------------

/**
 * The colour of each status, shown as the dot on task pills. Saves every status's colour, so a status set back to its
 * default stays on it even if the defaults change.
 */
function StatusColorsEditor({ space, onSave }: { space: Space; onSave: (colors: Record<TaskStatus, string>) => Promise<unknown> }) {
  const current = () => Object.fromEntries(STATUSES.map((s) => [s, statusColor(space.status_colors, s)])) as Record<TaskStatus, string>;
  const [colors, setColors] = useState(current);
  const { save, saving, status, touched } = useSaver(onSave);
  const dirty = JSON.stringify(colors) !== JSON.stringify(current());

  function pick(state: TaskStatus, color: string) {
    touched();
    setColors((prev) => ({ ...prev, [state]: color.toLowerCase() }));
  }

  return (
    <section className="panel flex flex-col gap-3" aria-label="Status colors">
      <div>
        <h2 className="text-base font-semibold">Status colors</h2>
        <p className="mt-1 text-[15px] text-text-muted">The colour of each status, shown as a dot on the task pills in notes.</p>
      </div>
      <ul className="flex flex-col gap-3">
        {STATUSES.map((state) => (
          <li key={state} className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[15px]">
            <span className="w-28 font-medium">{STATUS_LABELS[state]}</span>
            <ColorPicker
              label={STATUS_LABELS[state]}
              value={colors[state]}
              onChange={(next) => pick(state, next ?? DEFAULT_STATUS_COLORS[state])}
              allowNone={false}
            />
            {colors[state] !== DEFAULT_STATUS_COLORS[state] && (
              <button
                type="button"
                className="text-xs text-text-muted hover:text-text-primary"
                title="Back to the default colour"
                onClick={() => pick(state, DEFAULT_STATUS_COLORS[state])}
              >
                Reset
              </button>
            )}
          </li>
        ))}
      </ul>
      {status}
      <div className="flex gap-2">
        <button type="button" className="btn-primary" disabled={!dirty || saving} onClick={() => save(colors)}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </section>
  );
}

// --- Custom fields ------------------------------------------------------------------

const FIELD_TYPES: Record<CustomFieldType, string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  checkbox: "Checkbox",
  dropdown: "Dropdown",
  person: "Person",
};

/** A dropdown option being edited: `original` is its saved name (null if new), so a rename carries tasks over. */
type OptionDraft = { key: number; name: string; original: string | null; color: string | null };
type FieldDraft = { id: string; name: string; type: CustomFieldType; options: OptionDraft[]; showInline: boolean };

let nextOptionKey = 1;

function optionDraft(name: string, original: string | null, color: string | null): OptionDraft {
  return { key: nextOptionKey++, name, original, color };
}

function draftsOf(fields: CustomFieldDef[]): FieldDraft[] {
  return fields.map((f) => ({
    id: f.id,
    name: f.name,
    type: f.type,
    options: f.options.map((o) => optionDraft(o, o, f.colors?.[o] ?? null)),
    showInline: f.show_inline ?? false,
  }));
}

/** The options of a draft as saved: trimmed, without blanks or repeats (the first one's colour wins). */
function cleanOptions(draft: FieldDraft): OptionDraft[] {
  const seen = new Set<string>();
  return draft.options.flatMap((o) => {
    const name = o.name.trim();
    if (!name || seen.has(name)) return [];
    seen.add(name);
    return [{ ...o, name }];
  });
}

function schemaOf(drafts: FieldDraft[]): CustomFieldDef[] {
  return drafts.map((d) => {
    const options = d.type === "dropdown" ? cleanOptions(d) : [];
    return {
      id: d.id,
      name: d.name.trim(),
      type: d.type,
      options: options.map((o) => o.name),
      colors: Object.fromEntries(options.filter((o) => o.color).map((o) => [o.name, o.color!])),
      show_inline: d.showInline,
    };
  });
}

/** Field id -> old option -> new name, for the saved dropdown options that were renamed. */
function renamesOf(drafts: FieldDraft[], saved: CustomFieldDef[]): Record<string, Record<string, string>> {
  const renames: Record<string, Record<string, string>> = {};
  for (const draft of drafts) {
    if (draft.type !== "dropdown" || saved.find((f) => f.id === draft.id)?.type !== "dropdown") continue;
    for (const option of cleanOptions(draft)) {
      if (option.original !== null && option.original !== option.name) (renames[draft.id] ??= {})[option.original] = option.name;
    }
  }
  return renames;
}

/** A stable id for a new field: its name as a slug, numbered if taken. */
function fieldId(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 56) || "field";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
  return id;
}

type FieldsSave = { fields: CustomFieldDef[]; renames: Record<string, Record<string, string>> };

/**
 * The space's custom fields: click one to edit its name, type and (for a dropdown) its options and their colours.
 * Renamed options keep the tasks that held them; removing a field (or changing its type) clears the tasks' values that
 * no longer fit when saved.
 */
function CustomFieldsEditor({ space, onSave }: { space: Space; onSave: (change: FieldsSave) => Promise<Space> }) {
  const saved = space.custom_fields_schema;
  const [drafts, setDrafts] = useState(() => draftsOf(saved));
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [type, setType] = useState<CustomFieldType>("text");
  // After saving, start again from what the server kept (options' saved names included).
  const { save, saving, status, touched } = useSaver(async (change: FieldsSave) => setDrafts(draftsOf((await onSave(change)).custom_fields_schema)));

  const schema = schemaOf(drafts);
  const renames = renamesOf(drafts, saved);
  const dirty = JSON.stringify(schema) !== JSON.stringify(schemaOf(draftsOf(saved)));
  const valid = schema.every((f) => f.name && (f.type !== "dropdown" || f.options.length > 0));

  function add(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    touched();
    const id = fieldId(name, new Set(drafts.map((f) => f.id)));
    setDrafts((prev) => [...prev, { id, name: name.trim(), type, options: type === "dropdown" ? [optionDraft("", null, null)] : [], showInline: false }]);
    setEditing(id);
    setName("");
  }

  function update(id: string, change: (draft: FieldDraft) => Partial<FieldDraft>) {
    touched();
    setDrafts((prev) => prev.map((f) => (f.id === id ? { ...f, ...change(f) } : f)));
  }

  function remove(field: FieldDraft) {
    const wasSaved = saved.some((f) => f.id === field.id);
    if (wasSaved && !window.confirm(`Remove the field "${field.name}"? When you save, tasks lose their values for it.`)) return;
    touched();
    setDrafts((prev) => prev.filter((f) => f.id !== field.id));
  }

  return (
    <section className="panel flex flex-col gap-3" aria-label="Custom fields">
      <div>
        <h2 className="text-base font-semibold">Custom fields</h2>
        <p className="mt-1 text-[15px] text-text-muted">
          Extra fields every task in this space gets, shown in the task panel and the List view. Click a field to edit it;
          give a dropdown's options colours to show them as coloured pills on cards and to colour the Gantt by them.
        </p>
      </div>
      {drafts.length === 0 ? (
        <p className="text-[15px] text-text-muted">No custom fields yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border-default/60 rounded-lg border border-border-default">
          {drafts.map((field) => (
            <li key={field.id}>
              <FieldRow
                field={field}
                savedField={saved.find((f) => f.id === field.id)}
                open={editing === field.id}
                onToggle={() => setEditing((prev) => (prev === field.id ? null : field.id))}
                onChange={(change) => update(field.id, change)}
                onRemove={() => remove(field)}
              />
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} className="flex items-end gap-2 border-t border-border-default pt-3">
        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-[13px] font-semibold tracking-[0.08em] text-text-muted">NEW FIELD</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Hull number" maxLength={64} className="field py-1.5" />
        </label>
        <select aria-label="Type of the new field" value={type} onChange={(e) => setType(e.target.value as CustomFieldType)} className="field w-32 py-1.5">
          {Object.entries(FIELD_TYPES).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button type="submit" className="btn min-h-9" disabled={!name.trim()}>
          Add
        </button>
      </form>
      {status}
      <div className="flex gap-2">
        <button type="button" className="btn-primary" disabled={!dirty || !valid || saving} onClick={() => save({ fields: schema, renames })}>
          {saving ? "Saving…" : "Save"}
        </button>
        {dirty && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              touched();
              setDrafts(draftsOf(saved));
            }}
          >
            Revert
          </button>
        )}
      </div>
    </section>
  );
}

/** One field: a summary line that opens its editor. */
function FieldRow({
  field,
  savedField,
  open,
  onToggle,
  onChange,
  onRemove,
}: {
  field: FieldDraft;
  savedField: CustomFieldDef | undefined;
  open: boolean;
  onToggle: () => void;
  onChange: (change: (draft: FieldDraft) => Partial<FieldDraft>) => void;
  onRemove: () => void;
}) {
  const label = field.name.trim() || "field";
  const options = cleanOptions(field);
  const invalid = !field.name.trim() || (field.type === "dropdown" && options.length === 0);
  const typeChanged = savedField !== undefined && savedField.type !== field.type;

  function setOption(key: number, change: Partial<OptionDraft>) {
    onChange((d) => ({ options: d.options.map((o) => (o.key === key ? { ...o, ...change } : o)) }));
  }

  return (
    <div className={open ? "bg-surface-panel/60" : ""}>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`Edit ${label}`}
        onClick={onToggle}
        className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left hover:bg-surface-hover"
      >
        <span aria-hidden className={`inline-block text-[11px] text-text-muted transition-transform ${open ? "rotate-90" : ""}`}>
          ▶
        </span>
        <span className={`font-medium ${field.name.trim() ? "text-text-primary" : "text-text-muted"}`}>{field.name.trim() || "Unnamed field"}</span>
        <span className="font-mono text-[12px] uppercase tracking-wider text-text-muted">{FIELD_TYPES[field.type]}</span>
        {field.type === "dropdown" &&
          options.map((o) => (
            <Tag key={o.key} className={o.color ? "normal-case" : "normal-case border-border-default text-text-secondary"} style={o.color ? pillStyle(o.color) : undefined}>
              {o.name}
            </Tag>
          ))}
        {field.showInline && <span className="text-xs text-text-muted">· On new task cards</span>}
        {invalid && <span className="text-xs text-accent">Incomplete</span>}
      </button>

      {open && (
        <div className="flex flex-col gap-2.5 px-3 pb-3 pl-8">
          <div className="flex items-center gap-2">
            <input
              aria-label={`Name of ${label}`}
              value={field.name}
              onChange={(e) => onChange(() => ({ name: e.target.value }))}
              maxLength={64}
              className={`field flex-1 py-1.5 ${field.name.trim() ? "" : "border-accent"}`}
            />
            <select
              aria-label={`Type of ${label}`}
              value={field.type}
              onChange={(e) => {
                const next = e.target.value as CustomFieldType;
                onChange((d) => ({ type: next, options: next === "dropdown" && d.options.length === 0 ? [optionDraft("", null, null)] : d.options }));
              }}
              className="field w-32 py-1.5"
            >
              {Object.entries(FIELD_TYPES).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
            <button type="button" className="btn min-h-9 px-3 text-xs" onClick={onRemove}>
              Remove
            </button>
          </div>
          <label className="flex w-fit items-center gap-2 text-[14px] text-text-secondary">
            <input type="checkbox" checked={field.showInline} onChange={(e) => onChange(() => ({ showInline: e.target.checked }))} />
            Show in inline creation
            <span className="text-xs text-text-muted">(the "Add task" card and the List view's new task row)</span>
          </label>
          {typeChanged && (
            <p className="text-xs text-accent">
              Was {FIELD_TYPES[savedField.type]}: when you save, tasks' values that aren't valid for a {FIELD_TYPES[field.type].toLowerCase()} field are
              cleared.
            </p>
          )}
          {field.type === "dropdown" && (
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-semibold tracking-[0.08em] text-text-muted">OPTIONS</span>
              <ul className="flex flex-col gap-1.5">
                {field.options.map((option, index) => (
                  <li key={option.key} className="flex flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        aria-label={`Option ${index + 1} of ${label}`}
                        value={option.name}
                        onChange={(e) => setOption(option.key, { name: e.target.value })}
                        placeholder="Option"
                        maxLength={128}
                        className="field w-48 py-1"
                      />
                      <ColorPicker
                        label={option.name.trim() || `option ${index + 1}`}
                        value={option.color}
                        onChange={(color) => setOption(option.key, { color })}
                      />
                      <button
                        type="button"
                        aria-label={`Remove option ${option.name.trim() || index + 1}`}
                        title="Remove option (tasks keep it until changed)"
                        className="ml-auto px-1 text-text-muted hover:text-accent"
                        onClick={() => onChange((d) => ({ options: d.options.filter((o) => o.key !== option.key) }))}
                      >
                        ×
                      </button>
                    </div>
                    {option.original !== null && option.name.trim() && option.name.trim() !== option.original && (
                      <span className="text-xs text-text-muted">
                        Renamed from “{option.original}”: tasks holding it move to the new name.
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="self-start text-xs text-text-secondary hover:text-text-primary"
                onClick={() => onChange((d) => ({ options: [...d.options, optionDraft("", null, null)] }))}
              >
                + Add option
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// --- Projects -----------------------------------------------------------------------

/** The space's projects (folders marked as Project): their names and colours for pills and Gantt bars. */
function ProjectsEditor({ spaceId }: { spaceId: number }) {
  const { refreshTree } = useSpace();
  const [projects, setProjects] = useState<ProjectOption[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    getJson<ProjectOption[]>(`/api/projects?space_id=${spaceId}`, controller.signal)
      .then(setProjects)
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setLoadError(message(err));
      });
    return () => controller.abort();
  }, [spaceId]);

  return (
    <section id="projects" className="panel flex scroll-mt-4 flex-col gap-3" aria-label="Projects">
      <div>
        <h2 className="text-base font-semibold">Projects</h2>
        <p className="mt-1 text-[15px] text-text-muted">
          A project's colour is used for its pills and its Gantt bars. Mark a folder as Project in the sidebar to add one.
        </p>
      </div>
      {loadError && <p className="text-[15px] text-text-secondary">Could not load the projects ({loadError}).</p>}
      {projects === null && !loadError && <p className="text-[15px] text-text-muted">Loading…</p>}
      {projects?.length === 0 && <p className="text-[15px] text-text-muted">No projects in this space yet.</p>}
      {projects && projects.length > 0 && (
        <ul className="flex flex-col divide-y divide-border-default/60">
          {projects.map((project) => (
            <li key={project.id} className="py-2.5 first:pt-0 last:pb-0">
              <ProjectRow
                project={project}
                onSaved={(next) => {
                  setProjects((prev) => prev && prev.map((p) => (p.id === next.id ? { ...p, ...next } : p)));
                  refreshTree(); // the sidebar shows project colours
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ProjectRow({ project, onSaved }: { project: ProjectOption; onSaved: (project: ProjectOption) => void }) {
  const [name, setName] = useState(project.name);
  const [color, setColor] = useState(project.color);
  const { save, saving, status, touched } = useSaver(async (change: ProjectUpdate) => {
    const saved = await sendJson<ProjectOption>("PUT", `/api/projects/${project.id}`, change);
    onSaved({ ...project, name: saved.name, color: saved.color });
  });
  const dirty = name.trim() !== project.name || color !== project.color;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span
          className="rounded border px-1.5 py-px font-mono text-[12px] uppercase leading-4"
          style={color ? pillStyle(color) : undefined}
        >
          {project.code}
        </span>
        <input
          aria-label={`Name of ${project.code}`}
          value={name}
          onChange={(e) => {
            touched();
            setName(e.target.value);
          }}
          maxLength={200}
          className="field min-w-24 flex-1 py-1"
        />
        <ColorPicker
          label={project.code}
          value={color}
          onChange={(next) => {
            touched();
            setColor(next);
          }}
        />
        <button
          type="button"
          className="btn-primary min-h-8 shrink-0 px-3 text-xs"
          disabled={!dirty || !name.trim() || saving}
          onClick={() => save({ name: name.trim(), color })}
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
      {status}
    </div>
  );
}

type Draft = { command: string; description: string; instruction: string; whiteboard: boolean };
type PromptsState = { state: "loading" } | { state: "ok"; prompts: SavedPrompt[] } | { state: "error"; message: string };
/** Which form is open: a new command, or editing an existing one by id. */
type Editing = null | "new" | number;

const EMPTY_PROMPT: Draft = { command: "/", description: "", instruction: "", whiteboard: false };

/** The space's slash commands for the Co-pilot chat. */
function SavedPromptsEditor({ spaceId }: { spaceId: number }) {
  const [prompts, setPrompts] = useState<PromptsState>({ state: "loading" });
  const [editing, setEditing] = useState<Editing>(null);

  async function load(signal?: AbortSignal) {
    try {
      setPrompts({ state: "ok", prompts: await getJson<SavedPrompt[]>(`/api/prompts?space_id=${spaceId}`, signal) });
    } catch (err: unknown) {
      if (!signal?.aborted) setPrompts({ state: "error", message: message(err) });
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [spaceId]);

  /** Reload the list here and in the chat's command menu. */
  async function changed() {
    setEditing(null);
    await load();
    window.dispatchEvent(new Event(PROMPTS_CHANGED));
  }

  return (
    <section id="commands" className="panel flex flex-col gap-0 !px-0 !py-0" aria-label="Saved prompts">
      <div className="flex items-start justify-between gap-4 px-[22px] py-4">
        <div>
          <h2 className="text-base font-semibold">Saved prompts</h2>
          <p className="mt-1 text-[15px] text-text-muted">
            Slash commands for the Co-pilot chat in this space. Type the command (e.g.{" "}
            <span className="font-mono">/prep</span>) at the start of a message and the Co-pilot follows its
            instruction; anything after the command is passed along too.
          </p>
        </div>
        <button type="button" className="btn-primary shrink-0" onClick={() => setEditing("new")} disabled={editing === "new"}>
          New command
        </button>
      </div>
      {editing === "new" && (
        <div className="border-t border-border-default px-[22px] py-4">
          <PromptForm initial={EMPTY_PROMPT} spaceId={spaceId} onCancel={() => setEditing(null)} onSaved={changed} />
        </div>
      )}
      {prompts.state === "loading" && (
        <p className="border-t border-border-default px-[22px] py-4 text-[15px] text-text-muted">Loading…</p>
      )}
      {prompts.state === "error" && (
        <p className="border-t border-border-default px-[22px] py-4 text-[15px] text-text-secondary">
          Could not load the saved prompts ({prompts.message}).
        </p>
      )}
      {prompts.state === "ok" && prompts.prompts.length === 0 && editing !== "new" && (
        <p className="border-t border-border-default px-[22px] py-4 text-[15px] text-text-muted">
          No commands yet. Create one, e.g. <span className="font-mono">/prep</span> to draft a meeting prep brief.
        </p>
      )}
      {prompts.state === "ok" &&
        prompts.prompts.map((prompt) => (
          <div key={prompt.id} className="border-t border-border-default px-[22px] py-4">
            {editing === prompt.id ? (
              <PromptForm
                initial={{
                  command: prompt.command,
                  description: prompt.description,
                  instruction: prompt.instruction,
                  whiteboard: Boolean(prompt.whiteboard),
                }}
                id={prompt.id}
                spaceId={spaceId}
                onCancel={() => setEditing(null)}
                onSaved={changed}
              />
            ) : (
              <PromptRow prompt={prompt} onEdit={() => setEditing(prompt.id)} onDeleted={changed} />
            )}
          </div>
        ))}
    </section>
  );
}

function PromptRow({ prompt, onEdit, onDeleted }: { prompt: SavedPrompt; onEdit: () => void; onDeleted: () => void }) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (!window.confirm(`Delete ${prompt.command}?`)) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/prompts/${prompt.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await errorDetail(res));
      onDeleted();
    } catch (err: unknown) {
      setError(message(err));
      setDeleting(false);
    }
  }

  return (
    <div className="flex items-start gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-mono text-sm text-accent">{prompt.command}</span>
          {prompt.description && <span className="text-sm font-medium">{prompt.description}</span>}
          {prompt.whiteboard && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-accent/45 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent-soft"
              title="Shown in the Whiteboard 'Send to assistant' menu"
            >
              <MagicWandBadgeIcon />
              <span>Whiteboard</span>
            </span>
          )}
        </div>
        <p className="mt-1.5 whitespace-pre-wrap text-[15px] text-text-secondary">{prompt.instruction}</p>
        {error && <p className="mt-1.5 text-xs text-accent">Could not delete ({error}).</p>}
      </div>
      <div className="flex shrink-0 gap-2">
        <button type="button" className="btn !min-h-8 !text-xs" onClick={onEdit}>
          Edit
        </button>
        <button type="button" className="btn !min-h-8 !text-xs" onClick={remove} disabled={deleting}>
          {deleting ? "Deleting…" : "Delete"}
        </button>
      </div>
    </div>
  );
}

function PromptForm({
  initial,
  id,
  spaceId,
  onCancel,
  onSaved,
}: {
  initial: Draft;
  id?: number;
  spaceId: number;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Draft>({
    command: initial.command,
    description: initial.description,
    instruction: initial.instruction,
    whiteboard: Boolean(initial.whiteboard),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = /^\/?[a-z0-9][a-z0-9_-]*$/i.test(draft.command.trim()) && draft.instruction.trim() !== "";

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(id === undefined ? "/api/prompts" : `/api/prompts/${id}`, {
        method: id === undefined ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: draft.command,
          description: draft.description,
          instruction: draft.instruction,
          whiteboard: draft.whiteboard,
          space_id: spaceId,
        }),
      });
      if (!res.ok) throw new Error(await errorDetail(res));
      onSaved();
    } catch (err: unknown) {
      setError(message(err));
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <div className="grid grid-cols-[160px_minmax(0,1fr)] gap-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-semibold tracking-[0.08em] text-text-muted">COMMAND</span>
          <input
            value={draft.command}
            onChange={(e) => setDraft({ ...draft, command: e.target.value })}
            className="field font-mono"
            placeholder="/prep"
            maxLength={32}
            required
            autoFocus
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-semibold tracking-[0.08em] text-text-muted">DESCRIPTION</span>
          <input
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            className="field"
            placeholder="Draft a meeting prep brief"
            maxLength={200}
          />
        </label>
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-[13px] font-semibold tracking-[0.08em] text-text-muted">INSTRUCTION</span>
        <textarea
          value={draft.instruction}
          onChange={(e) => setDraft({ ...draft, instruction: e.target.value })}
          className="field min-h-32 resize-y leading-normal"
          placeholder="Read the open items from the last meeting and the project's overdue tasks, then draft a meeting prep brief…"
          required
        />
      </label>
      <label className="flex w-fit cursor-pointer items-center gap-2 text-[14px] text-text-secondary">
        <input
          type="checkbox"
          checked={draft.whiteboard}
          onChange={(e) => setDraft({ ...draft, whiteboard: e.target.checked })}
          className="h-4 w-4 rounded border-border-light accent-accent"
        />
        <span>Show in Whiteboard 'Send to assistant' menu</span>
      </label>
      {error && <p className="text-xs text-accent">Could not save ({error}).</p>}
      <div className="flex gap-2">
        <button type="submit" className="btn-primary" disabled={!valid || saving}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" className="btn" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function MagicWandBadgeIcon() {
  return (
    <svg aria-hidden width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 13.5L9.5 6.5 M8 5l3 3 M10.5 2.5v1.6 M10.5 2.5l1.2-1.2 M13.5 5.5h-1.6 M6.5 2.5v1.2 M13.5 9.5h-1.2" />
    </svg>
  );
}
