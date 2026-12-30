import { useState, type FormEvent } from "react";

import { ChevronRight, Doc, Folder } from "../components/icons";
import Sheet, { SheetHeader } from "../components/Sheet";
import { Button } from "../components/ui";
import { ApiError, message, sendJson } from "../lib/api";
import { dismissTopLayer } from "../lib/platform";
import type { NoteFile, TreeResponse } from "../lib/types";
import { FolderList } from "./ContentSheets";

const INBOX = "Inbox";

/** A note's file name from its title: nothing the file system refuses (the backend tidies the rest). */
export function fileStem(title: string): string {
  return title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/\s+/g, " ").replace(/-{2,}/g, "-").trim().replace(/^[. -]+|[. -]+$/g, "");
}

/** Where a new note goes by default: the folder you're in, else the first project's Notes-in, else the Inbox. */
export function defaultFolder(tree: TreeResponse | null, current?: string): string {
  if (current) return current;
  const project = tree?.content.folders.find((f) => f.is_project);
  if (project) return project.folders.some((f) => f.name === "Notes-in") ? `${project.path}/Notes-in` : project.path;
  return INBOX;
}

export default function NewNoteSheet({
  spaceId,
  tree,
  folder: initialFolder,
  onClose,
  onCreated,
}: {
  spaceId: number;
  tree: TreeResponse | null;
  folder?: string;
  onClose: () => void;
  onCreated: (note: NoteFile) => void;
}) {
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState(() => defaultFolder(tree, initialFolder));
  const [template, setTemplate] = useState<string>("");
  const [picker, setPicker] = useState<"folder" | "template" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // An open picker is a sheet (and so a history layer) of its own: Back steps out of it before it closes this one.
  const templates = tree?.templates ?? [];
  const templateName = templates.find((t) => t.path === template)?.title ?? "Blank Note";
  const stem = fileStem(title);
  const valid = stem.length > 0;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const note = await sendJson<NoteFile>("POST", "/api/notes", {
        space_id: spaceId,
        path: folder ? `${folder}/${stem}` : stem,
        title: title.trim(),
        ...(template ? { template } : {}),
      });
      onCreated(note);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? "A note with that name already exists in this folder. Pick another title." : message(err));
      setBusy(false);
    }
  };

  if (picker === "folder") {
    return (
      <Sheet key="folder-picker" full label="Choose folder" onClose={() => setPicker(null)} header={<SheetHeader title="Choose folder" kind="Destination" path={folder || "Top level"} />}
        footer={<Button className="w-full" onClick={() => dismissTopLayer()}>Use {folder ? folder.split("/").pop() : "Top level"}</Button>}>
        <div className="border-t border-border">
          <FolderList root={tree?.content ?? null} value={folder} onPick={setFolder} />
        </div>
      </Sheet>
    );
  }
  if (picker === "template") {
    return (
      <Sheet key="template-picker" label="Choose template" onClose={() => setPicker(null)} header={<SheetHeader title="Template" kind="Start from" />}>
        <div role="radiogroup" aria-label="Template" className="border-t border-border pb-1">
          {[{ path: "", title: "Blank Note" }, ...templates].map((t) => {
            const on = template === t.path;
            return (
              <button
                key={t.path || "blank"}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  setTemplate(t.path);
                  dismissTopLayer();
                }}
                className={`flex min-h-[52px] w-full items-center gap-3 px-4 text-left ${on ? "bg-accent/10" : "active:bg-surface-active"}`}
              >
                <Doc size={18} className={on ? "text-accent" : "text-text-muted"} />
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-[16px] ${on ? "font-semibold text-accent" : "text-text-primary"}`}>{t.title}</span>
                  <span className="block truncate font-mono text-xs text-text-muted">{t.path || "An empty draft"}</span>
                </span>
              </button>
            );
          })}
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      key="new-note"
      label="New note"
      onClose={onClose}
      header={<SheetHeader title="New note" kind="Draft" />}
      footer={
        <>
          {error && (
            <p role="alert" className="mb-2 text-sm text-danger">
              {error}
            </p>
          )}
          <Button type="submit" disabled={!valid} busy={busy} className="w-full" onClick={() => void submit()}>
            Create Draft Note
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4 px-4 pb-4">
        <div>
          <label htmlFor="new-title" className="mb-1 block text-xs font-medium text-text-muted">
            Title
          </label>
          <input
            id="new-title"
            data-autofocus
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            enterKeyHint="done"
            placeholder="Untitled note"
            autoCapitalize="sentences"
            className="h-10 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-text-primary placeholder:text-text-muted/70"
          />
        </div>
        <div>
          <span className="mb-1 block text-xs font-medium text-text-muted">Destination folder</span>
          <button type="button" onClick={() => setPicker("folder")} className="flex h-10 w-full items-center gap-3 rounded-xl border border-border-light bg-surface-panel px-3 text-left">
            <Folder size={18} className="flex-none text-text-muted" />
            <span className="min-w-0 flex-1 truncate font-mono text-sm text-text-primary">{folder || "Top level"}</span>
            <ChevronRight size={16} className="flex-none text-text-muted" />
          </button>
        </div>
        <div>
          <span className="mb-1 block text-xs font-medium text-text-muted">Template</span>
          <button type="button" onClick={() => setPicker("template")} className="flex h-10 w-full items-center gap-3 rounded-xl border border-border-light bg-surface-panel px-3 text-left">
            <Doc size={18} className="flex-none text-text-muted" />
            <span className="min-w-0 flex-1 truncate text-[16px] text-text-primary">{templateName}</span>
            <ChevronRight size={16} className="flex-none text-text-muted" />
          </button>
        </div>
        <button type="submit" className="hidden" aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
