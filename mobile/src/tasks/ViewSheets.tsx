import { useState } from "react";

import Sheet, { SheetHeader, SheetRow } from "../components/Sheet";
import { Check, Copy, Edit as EditIcon, Plus, Trash } from "../components/icons";
import { Button } from "../components/ui";
import { message } from "../lib/api";
import type { TaskView } from "../lib/views";

const BADGE: Record<string, string> = { list: "LIST", backlog: "BACKLOG", kanban: "BOARD" };

/**
 * The saved-view dropdown for the active mode, with the ad-hoc "All tasks" option first and a pinned `+ View` / `+ Board`
 * that turns into a name prompt inside the same sheet. Gantt views never reach this list (see `fetchViews`).
 */
export function ViewPickerSheet({
  mode,
  views,
  activeId,
  dirtyId,
  onPick,
  onCreate,
  onClose,
}: {
  mode: "list" | "board";
  views: TaskView[];
  activeId: number | null;
  /** The active view has unsaved filter edits. */
  dirtyId: number | null;
  onPick: (id: number | null) => void;
  onCreate: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = mode === "board" ? "+ Board" : "+ View";
  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate(name.trim());
      onClose();
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };
  return (
    <Sheet
      label="Saved views"
      onClose={onClose}
      header={<SheetHeader title={mode === "board" ? "Board views" : "List views"} kind="Saved views" />}
      footer={
        naming ? (
          <form
            className="pb-1"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <input data-autofocus autoFocus aria-label="View name" value={name} maxLength={64} placeholder={mode === "board" ? "Board name" : "View name"} enterKeyHint="done" onChange={(e) => setName(e.target.value)} className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-text-primary" />
            {error && (
              <p role="alert" className="mt-1 text-sm text-danger">
                {error}
              </p>
            )}
            <div className="mt-2 flex gap-3">
              <Button tone="secondary" className="flex-1" onClick={() => setNaming(false)}>
                Back
              </Button>
              <Button type="submit" busy={busy} disabled={!name.trim()} className="flex-1">
                Save {mode === "board" ? "board" : "view"}
              </Button>
            </div>
          </form>
        ) : (
          <button type="button" onClick={() => setNaming(true)} className="-mt-1 mb-1 flex h-[52px] w-full items-center gap-3 text-left text-[16px] font-medium text-accent">
            {label}
            <span className="font-mono text-xs font-normal text-text-muted">from the current filters</span>
          </button>
        )
      }
    >
      <div className="border-t border-border" role="listbox" aria-label="Saved views">
        <Row label={mode === "board" ? "All tasks (board)" : "All tasks"} badge="AD HOC" on={activeId === null} dirty={dirtyId === null} onClick={() => { onPick(null); onClose(); }} />
        {views.map((v) => (
          <Row key={v.id} label={v.name} badge={BADGE[v.view_type] ?? v.view_type.toUpperCase()} on={activeId === v.id} dirty={dirtyId === v.id} onClick={() => { onPick(v.id); onClose(); }} />
        ))}
        {!views.length && <p className="px-4 py-3 text-sm text-text-muted">No saved {mode === "board" ? "boards" : "views"} yet. Set filters, then save one.</p>}
      </div>
    </Sheet>
  );
}

function Row({ label, badge, on, dirty, onClick }: { label: string; badge: string; on: boolean; dirty: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={on}
      onClick={onClick}
      className={`flex h-[52px] w-full items-center gap-3 px-4 text-left text-[16px] active:bg-surface-active ${on ? "bg-accent/10 text-accent" : "text-text-primary"}`}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {dirty && <span className="h-1.5 w-1.5 flex-none rounded-full bg-accent" aria-label="unsaved changes" role="img" />}
      <span className="flex-none rounded-full border border-border-light px-2 font-mono text-xs text-text-muted">{badge}</span>
      {on && <Check size={18} className="flex-none" />}
    </button>
  );
}

/** `Update "<view>"` (a PUT that keeps the view's Gantt settings) or `Save as new…`. */
export function SaveViewSheet({ view, onUpdate, onSaveNew, onClose }: { view: TaskView | null; onUpdate: () => Promise<void>; onSaveNew: (name: string) => Promise<void>; onClose: () => void }) {
  const [naming, setNaming] = useState(!view);
  const [name, setName] = useState(view ? `${view.name} (copy)` : "");
  const [busy, setBusy] = useState<"update" | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (which: "update" | "new", fn: () => Promise<void>) => {
    setBusy(which);
    setError(null);
    try {
      await fn();
      onClose();
    } catch (err) {
      setError(message(err));
      setBusy(null);
    }
  };
  return (
    <Sheet label="Save view" onClose={onClose} header={<SheetHeader title="Save view" kind="Filters" />}>
      <div className="border-t border-border pb-2">
        {!naming && view && (
          <>
            <SheetRow icon={<EditIcon size={20} />} label={busy === "update" ? "Saving…" : `Update “${view.name}”`} accent onClick={() => void run("update", onUpdate)} disabled={!!busy} />
            <SheetRow icon={<Plus size={20} />} label="Save as new…" onClick={() => setNaming(true)} disabled={!!busy} />
            <p className="px-4 pb-1 text-sm text-text-muted">Updating changes this view on the desktop too.</p>
          </>
        )}
        {naming && (
          <form
            className="px-4 pt-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) void run("new", () => onSaveNew(name.trim()));
            }}
          >
            <input data-autofocus autoFocus aria-label="New view name" value={name} maxLength={64} placeholder="View name" enterKeyHint="done" onChange={(e) => setName(e.target.value)} className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-text-primary" />
            <div className="mt-3 flex gap-3">
              {view && (
                <Button tone="secondary" className="flex-1" onClick={() => setNaming(false)}>
                  Back
                </Button>
              )}
              <Button type="submit" busy={busy === "new"} disabled={!name.trim()} className="flex-1">
                Save new view
              </Button>
            </div>
          </form>
        )}
        {error && (
          <p role="alert" className="px-4 pt-2 text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}

/** The `⋮` actions of a saved view: Rename, Duplicate, Delete. Each hands over to the caller (which swaps this sheet for the next). */
export function ViewActionsSheet({ view, onRename, onDuplicate, onDelete, onClose }: { view: TaskView; onRename: () => void; onDuplicate: () => void; onDelete: () => void; onClose: () => void }) {
  return (
    <Sheet label="View actions" onClose={onClose} header={<SheetHeader title={view.name} kind={BADGE[view.view_type]} />}>
      <div className="border-t border-border">
        <SheetRow icon={<EditIcon size={20} />} label="Rename" onClick={onRename} />
        <SheetRow icon={<Copy size={20} />} label="Duplicate" onClick={onDuplicate} />
        <SheetRow icon={<Trash size={20} />} label="Delete" danger onClick={onDelete} />
      </div>
    </Sheet>
  );
}
