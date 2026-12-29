import { useState, type FormEvent } from "react";

import { ChevronRight, Folder, Mic } from "../components/icons";
import Sheet, { SheetHeader } from "../components/Sheet";
import { Button } from "../components/ui";
import { ApiError, message, sendJson } from "../lib/api";
import { dismissTopLayer } from "../lib/platform";
import type { NoteFile, TreeResponse } from "../lib/types";
import { newWidgetId, useVoice } from "../lib/voiceContext";
import { FolderList } from "./ContentSheets";
import { fileStem } from "./NewNoteSheet";

const pad = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const when = (d: Date) => `Untitled Meeting on ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, `;
const meetingTitle = (d = new Date()) => `${when(d)}${pad(d.getHours())}:${pad(d.getMinutes())}`;
const meetingStem = (d = new Date()) => `${when(d)}${pad(d.getHours())}-${pad(d.getMinutes())}`;

/**
 * Meeting minutes: a title (optional), a folder, and one tap to start. The microphone is asked for first, inside that tap;
 * only once it is live is the note created, with a listen widget at its top, and the recording is handed to the app's
 * voice context so it carries on wherever the user goes. A refused microphone leaves no note behind.
 */
export default function MeetingSetupSheet({
  spaceId,
  tree,
  defaultFolder,
  onClose,
  onCreated,
}: {
  spaceId: number;
  tree: TreeResponse | null;
  defaultFolder: string;
  onClose: () => void;
  onCreated: (path: string) => void;
}) {
  const voice = useVoice();
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState(defaultFolder);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const custom = fileStem(title).length > 0;

  const begin = async (useDefaults: boolean, e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    if (voice.busy) return setError("A recording is already running. Stop it before starting a meeting.");
    const named = custom && !useDefaults;
    const where = useDefaults ? defaultFolder : folder;
    setBusy(true);
    setError(null);
    let recorder;
    try {
      // Inside the tap, so the browser's microphone prompt is allowed. No note exists until this succeeds.
      recorder = await voice.acquireMic();
    } catch (err) {
      setError(message(err));
      setBusy(false);
      return;
    }
    const widgetId = newWidgetId();
    const now = new Date();
    const stem = named ? fileStem(title) : meetingStem(now);
    try {
      const note = await sendJson<NoteFile>("POST", "/api/notes", {
        space_id: spaceId,
        path: where ? `${where}/${stem}` : stem,
        title: named ? title.trim() : meetingTitle(now),
        content: "```listen\n" + JSON.stringify({ id: widgetId, status: "idle", source: "mic" }) + "\n```\n\n",
        // A title the user typed must not silently become another note's neighbour: that's a 409 they can fix.
        unique: !named,
      });
      voice.attachSession({ recorder, widgetId, spaceId, notePath: note.path, autoTitle: !named });
      onCreated(note.path);
    } catch (err) {
      recorder.cleanup();
      setError(err instanceof ApiError && err.status === 409 ? "A note with that name already exists in this folder. Pick another title." : message(err));
      setBusy(false);
    }
  };

  if (picking) {
    return (
      <Sheet
        key="folder-picker"
        full
        label="Choose folder"
        onClose={() => setPicking(false)}
        header={<SheetHeader title="Choose folder" kind="Destination" path={folder || "Top level"} />}
        footer={
          <Button className="w-full" onClick={() => dismissTopLayer()}>
            Use {folder ? folder.split("/").pop() : "Top level"}
          </Button>
        }
      >
        <div className="border-t border-border">
          <FolderList root={tree?.content ?? null} value={folder} onPick={setFolder} />
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      key="meeting"
      label="Meeting minutes"
      onClose={onClose}
      header={<SheetHeader title="Meeting minutes" kind="Listen" />}
      footer={
        <>
          {error && (
            <p role="alert" className="mb-2 text-sm text-danger">
              {error}
            </p>
          )}
          <Button className="w-full !h-10 !text-sm" busy={busy} onClick={() => void begin(false)}>
            <Mic size={16} />
            Start Meeting &amp; Listen
          </Button>
          <button
            type="button"
            disabled={custom || busy}
            onClick={() => void begin(true)}
            className="mt-1 flex h-9 w-full items-center justify-center text-sm font-medium text-text-secondary disabled:opacity-45"
          >
            Use defaults
          </button>
          <p className="truncate pb-1 text-center font-mono text-xs text-text-muted">Saves to {defaultFolder || "Top level"} · auto-title from topic</p>
        </>
      }
    >
      <form onSubmit={(e) => void begin(false, e)} className="space-y-4 px-4 pb-4">
        <div>
          <label htmlFor="meeting-title" className="mb-1 block text-xs font-medium text-text-muted">
            Title
          </label>
          <input
            id="meeting-title"
            data-autofocus
            autoFocus
            aria-label="Meeting title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            enterKeyHint="go"
            placeholder="Meeting title (optional)"
            autoCapitalize="sentences"
            className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-text-primary placeholder:text-text-muted/70"
          />
        </div>
        <div>
          <span className="mb-1 block text-xs font-medium text-text-muted">Destination folder</span>
          <button type="button" onClick={() => setPicking(true)} className="flex h-12 w-full items-center gap-3 rounded-xl border border-border-light bg-surface-panel px-3 text-left">
            <Folder size={18} className="flex-none text-text-muted" />
            <span className="min-w-0 flex-1 truncate font-mono text-sm text-text-primary">{folder || "Top level"}</span>
            <ChevronRight size={16} className="flex-none text-text-muted" />
          </button>
        </div>
        <button type="submit" className="hidden" aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
