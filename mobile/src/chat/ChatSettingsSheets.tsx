import { useEffect, useState } from "react";

import { Check, Refresh } from "../components/icons";
import Sheet, { SheetHeader } from "../components/Sheet";
import { Button, Spinner } from "../components/ui";
import { getJson, message } from "../lib/api";
import { bareModel, EFFORT_KEY, EFFORTS, fetchModels, MODE_KEY, MODEL_GROUPS, MODEL_KEY, MODES, refreshModels, type AccessMode, type Effort } from "../lib/chatApi";
import { useSpace } from "../lib/space";
import type { NoteRecent } from "../lib/types";
import { OptionSheet } from "../tasks/Pickers";

const CAUTION = "#F59E4B";

/** One radio row of a settings sheet: a label, a hint and a tick. */
function ChoiceRow({ label, hint, on, caution, onClick }: { label: string; hint?: string; on: boolean; caution?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={`flex min-h-[56px] w-full items-center gap-3 px-4 py-2 text-left ${on ? (caution ? "bg-[rgba(245,158,75,0.12)]" : "bg-accent/10") : "active:bg-surface-active"}`}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[16px]" style={{ color: on ? (caution ? CAUTION : "#F2B544") : "#E8EEF1", fontWeight: on ? 600 : 400 }}>
          {label}
        </span>
        {hint && <span className="block text-sm text-text-muted">{hint}</span>}
      </span>
      {on && <Check size={18} style={{ color: caution ? CAUTION : "#F2B544" }} />}
    </button>
  );
}

export function AccessModeSheet({ value, onPick, onClose }: { value: AccessMode; onPick: (m: AccessMode) => void; onClose: () => void }) {
  return (
    <Sheet label="Access mode" onClose={onClose} header={<SheetHeader title="Access mode" kind="What Co-Pilot may do" />}>
      <div role="radiogroup" aria-label="Access mode" className="border-t border-border pb-1">
        {MODES.map((m) => (
          <ChoiceRow
            key={m.value}
            label={m.label}
            hint={m.hint}
            on={value === m.value}
            caution={m.value === "write_directly"}
            onClick={() => {
              localStorage.setItem(MODE_KEY, m.value);
              onPick(m.value);
              onClose();
            }}
          />
        ))}
      </div>
      <p className="px-4 pb-3 pt-1 text-sm" style={{ color: value === "write_directly" ? CAUTION : "#97A5AE" }}>
        {value === "write_directly" ? "Write directly saves Co-Pilot's edits without asking. Switch back to Ask first to review each one." : "Your choice is remembered on this device."}
      </p>
    </Sheet>
  );
}

export function EffortSheet({ value, onPick, onClose }: { value: Effort; onPick: (e: Effort) => void; onClose: () => void }) {
  return (
    <Sheet label="Effort" onClose={onClose} header={<SheetHeader title="Reasoning effort" kind="Effort" />}>
      <div role="radiogroup" aria-label="Effort" className="border-t border-border pb-1">
        {EFFORTS.map((e) => (
          <ChoiceRow
            key={e.value}
            label={e.label}
            hint={e.hint}
            on={value === e.value}
            onClick={() => {
              localStorage.setItem(EFFORT_KEY, e.value);
              onPick(e.value);
              onClose();
            }}
          />
        ))}
      </div>
    </Sheet>
  );
}

/** Models, grouped as on the desktop (Claude on the local CLI, Gemini on its API), with Refresh models. The server's first is the default. */
export function ModelSheet({ value, onPick, onClose }: { value: string | null; onPick: (m: string) => void; onClose: () => void }) {
  const [models, setModels] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    let live = true;
    fetchModels()
      .then((list) => live && setModels(list))
      .catch((err) => live && setError(message(err)));
    return () => {
      live = false;
    };
  }, []);
  const current = value ?? (models?.[0] ? bareModel(models[0]) : null);
  const refresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      setModels(await refreshModels());
    } catch (err) {
      setError(message(err));
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <Sheet
      label="Model"
      onClose={onClose}
      header={<SheetHeader title="Model" kind="Agent" />}
      footer={
        <Button tone="secondary" busy={refreshing} onClick={() => void refresh()} className="mb-1 w-full">
          <Refresh size={18} />
          Refresh models
        </Button>
      }
    >
      <div role="radiogroup" aria-label="Model" className="border-t border-border pb-1">
        {!models && !error && (
          <div className="flex justify-center p-6 text-text-muted">
            <Spinner size={20} />
          </div>
        )}
        {error && (
          <p role="alert" className="px-4 py-3 text-sm text-danger">
            Couldn't load models: {error}
          </p>
        )}
        {models &&
          MODEL_GROUPS.map((group) => {
            const list = models.map(bareModel).filter(group.matches);
            if (!list.length) return null;
            return (
              <div key={group.label}>
                <div className="flex items-center justify-between px-4 pb-1 pt-3 text-xs font-semibold tracking-[0.06em] text-text-muted">
                  <span>{group.label.toUpperCase()}</span>
                  <span className="font-mono font-normal">{group.badge}</span>
                </div>
                {list.map((name) => (
                  <button
                    key={name}
                    type="button"
                    role="radio"
                    aria-checked={current === name}
                    onClick={() => {
                      localStorage.setItem(MODEL_KEY, name);
                      onPick(name);
                      onClose();
                    }}
                    className={`flex min-h-[52px] w-full items-center gap-3 px-4 text-left ${current === name ? "bg-accent/10" : "active:bg-surface-active"}`}
                  >
                    <span className={`min-w-0 flex-1 truncate font-mono text-sm ${current === name ? "font-medium text-accent" : "text-text-primary"}`}>{name}</span>
                    {current === name && <Check size={18} className="text-accent" />}
                  </button>
                ))}
              </div>
            );
          })}
      </div>
    </Sheet>
  );
}

/** Picks the notes a conversation is linked to (any number); Apply hands back the whole set. */
export function LinkNotesSheet({ linked, onApply, onClose }: { linked: string[]; onApply: (paths: string[]) => void; onClose: () => void }) {
  const { spaceId } = useSpace();
  const [notes, setNotes] = useState<NoteRecent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    getJson<NoteRecent[]>(`/api/notes/recent?space_id=${spaceId}`)
      .then((list) => live && setNotes(list))
      .catch((err) => live && setError(message(err)));
    return () => {
      live = false;
    };
  }, [spaceId]);
  return (
    <OptionSheet
      title="Link notes"
      kind="Conversation"
      mode="multi"
      searchable
      searchLabel="Find a note"
      options={(notes ?? []).map((n) => ({ value: n.path, label: n.title, sub: n.path }))}
      selected={linked}
      onApply={onApply}
      onClose={onClose}
      empty={error ? `Couldn't load notes: ${error}` : notes ? "No notes match." : "Loading notes…"}
    />
  );
}
