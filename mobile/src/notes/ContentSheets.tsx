import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { Button, useToast } from "../components/ui";
import { Copy, Edit, Folder, FolderPlus, MoveTo, NotePlus, Trash } from "../components/icons";
import Sheet, { SheetHeader, SheetRow } from "../components/Sheet";
import { ApiError, message, sendJson } from "../lib/api";
import { dismissTopLayer } from "../lib/platform";
import type { FolderNode, NoteSummary, TreeResponse } from "../lib/types";
import { countNotes } from "./useNotesData";

export type Target = { kind: "folder"; folder: FolderNode } | { kind: "note"; note: NoteSummary };
export type Overlay =
  | { k: "actions"; target: Target }
  | { k: "rename"; target: Target }
  | { k: "move"; target: Target }
  | { k: "delete"; target: Target }
  | { k: "newFolder"; parent: string }
  | { k: "newNote"; folder?: string }
  | { k: "meeting" };

const pathOf = (t: Target) => (t.kind === "folder" ? t.folder.path : t.note.path);
const nameOf = (t: Target) => (t.kind === "folder" ? t.folder.name : t.note.title);
const stemOf = (path: string) => (path.split("/").pop() ?? path).replace(/\.md$/i, "");
const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");

/** Everything the content sheets need from the notes screen. */
export type SheetContext = {
  spaceId: number;
  tree: TreeResponse | null;
  setOverlay: (o: Overlay | null) => void;
  /** After a change: reload the lists. */
  changed: () => void;
  /** Open a (new) note in the editor. */
  openNote: (path: string, edit: boolean, focusBody?: boolean) => void;
};

export function ContentSheets({ overlay, ctx }: { overlay: Overlay | null; ctx: SheetContext }) {
  if (!overlay) return null;
  const close = () => ctx.setOverlay(null);
  switch (overlay.k) {
    case "actions":
      return <ActionsSheet target={overlay.target} ctx={ctx} onClose={close} />;
    case "rename":
      return <RenameSheet target={overlay.target} ctx={ctx} onClose={close} />;
    case "move":
      return <MoveSheet target={overlay.target} ctx={ctx} onClose={close} />;
    case "delete":
      return <DeleteSheet target={overlay.target} ctx={ctx} onClose={close} />;
    case "newFolder":
      return <NewFolderSheet parent={overlay.parent} ctx={ctx} onClose={close} />;
    default:
      return null;
  }
}

function ActionsSheet({ target, ctx, onClose }: { target: Target; ctx: SheetContext; onClose: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const isFolder = target.kind === "folder";
  // A project root is the project's home: renaming, moving or deleting it from a phone is too easy to regret.
  const locked = target.kind === "folder" && target.folder.is_project;
  const path = pathOf(target);

  const duplicate = async () => {
    setBusy(true);
    try {
      await sendJson("POST", "/api/content/duplicate", { space_id: ctx.spaceId, path });
      toast("Duplicated");
      ctx.changed();
      onClose();
    } catch (err) {
      toast(message(err), "error");
      setBusy(false);
    }
  };

  return (
    <Sheet
      label={`${isFolder ? "Folder" : "Note"} actions`}
      onClose={onClose}
      header={<SheetHeader title={nameOf(target)} kind={isFolder ? (locked ? "Project" : "Folder") : "Note"} path={path} />}
    >
      <div className="border-t border-border pb-1">
        {isFolder && (
          <>
            <SheetRow accent icon={<NotePlus />} label="New note here" onClick={() => ctx.setOverlay({ k: "newNote", folder: path })} />
            <SheetRow icon={<FolderPlus />} label="New subfolder" onClick={() => ctx.setOverlay({ k: "newFolder", parent: path })} />
          </>
        )}
        {!locked && <SheetRow icon={<Edit />} label="Rename" onClick={() => ctx.setOverlay({ k: "rename", target })} />}
        {!isFolder && <SheetRow icon={<Copy />} label={busy ? "Duplicating…" : "Duplicate"} disabled={busy} onClick={duplicate} />}
        {!locked && <SheetRow icon={<MoveTo />} label="Move…" onClick={() => ctx.setOverlay({ k: "move", target })} />}
        {locked && <p className="px-4 py-3 text-sm text-text-muted">Project folders are managed on the desktop.</p>}
        {!locked && (
          <>
            <div className="mx-4 my-1 border-t border-border" />
            <SheetRow danger icon={<Trash />} label="Delete" onClick={() => ctx.setOverlay({ k: "delete", target })} />
          </>
        )}
      </div>
    </Sheet>
  );
}

function useSubmit(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guard = useRef(false);
  const run = async (fn: () => Promise<unknown>) => {
    if (guard.current) return;
    guard.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Couldn't reach the server. ${message(err)}`);
    } finally {
      guard.current = false;
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function RenameSheet({ target, ctx, onClose }: { target: Target; ctx: SheetContext; onClose: () => void }) {
  const toast = useToast();
  const initial = target.kind === "note" ? stemOf(target.note.path) : target.folder.name;
  const [name, setName] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useSubmit(() => {
    ctx.changed();
    onClose();
  });
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const valid = name.trim().length > 0 && name.trim() !== initial && !/[\\/]/.test(name);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    void run(async () => {
      await sendJson("POST", "/api/content/rename", { space_id: ctx.spaceId, path: pathOf(target), name: name.trim() });
      toast("Renamed");
    });
  };
  return (
    <Sheet label="Rename" onClose={onClose} header={<SheetHeader title="Rename" kind={target.kind === "folder" ? "Folder" : "Note"} path={pathOf(target)} />}>
      <form onSubmit={submit} className="px-4 pb-3">
        <label className="mb-1 block text-xs font-medium text-text-muted" htmlFor="rename-input">
          Name
        </label>
        <input
          id="rename-input"
          ref={input}
          data-autofocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          enterKeyHint="done"
          autoCapitalize="sentences"
          className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-text-primary"
        />
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
        <Button type="submit" disabled={!valid} busy={busy} className="mt-4 w-full">
          Rename
        </Button>
      </form>
    </Sheet>
  );
}

function NewFolderSheet({ parent, ctx, onClose }: { parent: string; ctx: SheetContext; onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const { busy, error, run } = useSubmit(() => {
    ctx.changed();
    onClose();
  });
  const valid = name.trim().length > 0 && !/[\\/]/.test(name);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    void run(async () => {
      await sendJson("POST", "/api/folders", { space_id: ctx.spaceId, path: parent ? `${parent}/${name.trim()}` : name.trim() });
      toast("Folder created");
    });
  };
  return (
    <Sheet label="New subfolder" onClose={onClose} header={<SheetHeader title="New subfolder" kind="Folder" path={parent || "Top level"} />}>
      <form onSubmit={submit} className="px-4 pb-3">
        <label className="mb-1 block text-xs font-medium text-text-muted" htmlFor="folder-input">
          Folder name
        </label>
        <input
          id="folder-input"
          data-autofocus
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          enterKeyHint="done"
          className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-text-primary"
        />
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
        <Button type="submit" disabled={!valid} busy={busy} className="mt-4 w-full">
          Create folder
        </Button>
      </form>
    </Sheet>
  );
}

function DeleteSheet({ target, ctx, onClose }: { target: Target; ctx: SheetContext; onClose: () => void }) {
  const toast = useToast();
  const { busy, error, run } = useSubmit(() => {
    ctx.changed();
    onClose();
  });
  const count = target.kind === "folder" ? countNotes(target.folder) : 0;
  return (
    <Sheet label="Delete" onClose={onClose} header={<SheetHeader title={`Delete ${nameOf(target)}?`} kind={target.kind === "folder" ? "Folder" : "Note"} path={pathOf(target)} />}>
      <div className="px-4 pb-3">
        <p className="text-[16px] text-text-secondary">
          {target.kind === "folder"
            ? `This removes the folder and the ${count} ${count === 1 ? "note" : "notes"} in it.`
            : "This removes the note from your notes."}{" "}
          Recoverable from version history on desktop.
        </p>
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
        <div className="mt-4 flex gap-3">
          <Button tone="secondary" className="flex-1" onClick={() => dismissTopLayer()}>
            Cancel
          </Button>
          <Button
            tone="danger"
            className="flex-1"
            busy={busy}
            onClick={() =>
              void run(async () => {
                await sendJson("DELETE", `/api/content?space_id=${ctx.spaceId}&path=${encodeURIComponent(pathOf(target))}`);
                toast("Deleted");
              })
            }
          >
            Delete
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

// ---- Folder picker (Move, and the New Note destination) -------------------------------------------------------------------

type PickerRow = { path: string; name: string; depth: number; disabled: boolean; isProject: boolean };

function flatten(folder: FolderNode, depth: number, blocked: string | null, rows: PickerRow[]) {
  for (const f of folder.folders) {
    const disabled = !!blocked && (f.path === blocked || f.path.startsWith(`${blocked}/`));
    rows.push({ path: f.path, name: f.name, depth, disabled, isProject: f.is_project });
    flatten(f, depth + 1, blocked, rows);
  }
}

/** The folder rows of a picker: folders only, indented, with `blocked` (an item being moved) and its descendants disabled. */
export function FolderList({
  root,
  value,
  onPick,
  blocked,
  rootLabel = "Top level",
}: {
  root: FolderNode | null;
  value: string;
  onPick: (path: string) => void;
  blocked?: string | null;
  rootLabel?: string;
}) {
  const rows = useMemo(() => {
    const out: PickerRow[] = [];
    if (root) flatten(root, 1, blocked ?? null, out);
    return out;
  }, [root, blocked]);
  const Row = ({ path, name, depth, disabled }: { path: string; name: string; depth: number; disabled: boolean }) => {
    const selected = value === path;
    return (
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        disabled={disabled}
        onClick={() => onPick(path)}
        className={`flex min-h-[48px] w-full items-center gap-3 pr-4 text-left disabled:opacity-35 ${selected ? "bg-accent/10" : "active:bg-surface-active"}`}
        style={{ paddingLeft: 16 + depth * 16 }}
      >
        <Folder size={18} className={selected ? "text-accent" : "text-text-muted"} />
        <span className={`min-w-0 flex-1 truncate text-[16px] ${selected ? "font-semibold text-accent" : "text-text-primary"}`}>{name}</span>
        {selected && <span className="font-mono text-xs text-accent">selected</span>}
        {disabled && <span className="font-mono text-xs text-text-muted">inside itself</span>}
      </button>
    );
  };
  return (
    <div role="radiogroup" aria-label="Folder">
      <Row path="" name={rootLabel} depth={0} disabled={false} />
      {rows.map((r) => (
        <Row key={r.path} {...r} />
      ))}
    </div>
  );
}

function MoveSheet({ target, ctx, onClose }: { target: Target; ctx: SheetContext; onClose: () => void }) {
  const toast = useToast();
  const path = pathOf(target);
  const current = parentOf(path);
  const [dest, setDest] = useState(current);
  const { busy, error, run } = useSubmit(() => {
    ctx.changed();
    onClose();
  });
  return (
    <Sheet
      full
      label="Move to folder"
      onClose={onClose}
      header={<SheetHeader title={`Move ${nameOf(target)}`} kind="Move to" path={`Now in ${current || "Top level"}`} />}
      footer={
        <>
          {error && (
            <p role="alert" className="mb-2 text-sm text-danger">
              {error}
            </p>
          )}
          <Button
            className="w-full"
            disabled={dest === current}
            busy={busy}
            onClick={() =>
              void run(async () => {
                await sendJson("POST", "/api/content/move", { space_id: ctx.spaceId, path, destination: dest });
                toast("Moved");
              })
            }
          >
            Move here{dest ? ` · ${dest.split("/").pop()}` : " · Top level"}
          </Button>
        </>
      }
    >
      <div className="border-t border-border">
        <FolderList root={ctx.tree?.content ?? null} value={dest} onPick={setDest} blocked={target.kind === "folder" ? target.folder.path : null} />
      </div>
    </Sheet>
  );
}
