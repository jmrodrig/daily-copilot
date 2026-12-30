import { useRef, useState } from "react";

import { Pause, Play } from "../components/icons";
import Sheet, { SheetHeader } from "../components/Sheet";
import { Button } from "../components/ui";
import { message, sendJson } from "../lib/api";
import { usePeople } from "../lib/people";
import { apiUrl, dismissTopLayer } from "../lib/platform";
import type { ListenData } from "./MobileListenWidget";

type TagResponse = { block: ListenData; note_updated: boolean; has_untagged: boolean };

/**
 * Names the speakers of a recording: play a few seconds of each, type a name or pick someone from the space's People,
 * and Save once. Each name enrols the voice (so they're recognised next time) and renames the speaker in the note.
 */
export default function SpeakerTagSheet({
  data,
  notePath,
  spaceId,
  onClose,
  onSaved,
}: {
  data: ListenData;
  notePath: string;
  spaceId: number;
  onClose: () => void;
  onSaved: (block: ListenData) => void;
}) {
  const participants = data.participants ?? [];
  const { people } = usePeople(spaceId);
  const [names, setNames] = useState<Record<string, string>>(() => Object.fromEntries(participants.map((p) => [p.speaker_id, p.is_tagged ? p.display_name : ""])));
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [untag, setUntag] = useState<Set<string>>(new Set());
  const [playing, setPlaying] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  const play = (id: string, url: string) => {
    audio.current?.pause();
    if (playing === id) return setPlaying(null);
    const el = new Audio(apiUrl(url));
    audio.current = el;
    el.onended = () => setPlaying((cur) => (cur === id ? null : cur));
    setPlaying(id);
    el.play().catch((err: unknown) => {
      setPlaying(null);
      setError(`Couldn't play the snippet (${message(err)}).`);
    });
  };

  type Change = { p: (typeof participants)[number]; kind: "tag" | "untag"; name: string };
  const changes = participants.flatMap<Change>((p) => {
    const name = (names[p.speaker_id] ?? "").trim();
    if (p.is_tagged && untag.has(p.speaker_id)) return [{ p, kind: "untag", name }];
    if (name && (!p.is_tagged || name !== p.display_name)) return [{ p, kind: "tag", name }];
    return [];
  });

  const save = async () => {
    setBusy(true);
    setError(null);
    audio.current?.pause();
    let block = data;
    try {
      for (const { p, kind, name } of changes) {
        const common = { speaker_id: p.speaker_id, block, widget_id: data.id, space_id: spaceId, note_path: notePath || undefined };
        const res =
          kind === "tag"
            ? await sendJson<TagResponse>("POST", "/api/voice/tag-participant", { ...common, alias: name, email: emails[p.speaker_id] || p.email || undefined, audio_stem: p.audio_stem ?? undefined, cluster_id: p.cluster_id ?? undefined })
            : await sendJson<TagResponse>("POST", "/api/voice/untag-participant", common);
        block = res.block;
      }
      if (changes.length) onSaved(block);
      dismissTopLayer();
    } catch (err) {
      if (block !== data) onSaved(block);
      setError(message(err));
      setBusy(false);
    }
  };

  return (
    <Sheet
      full
      label="Tag speakers"
      onClose={() => {
        audio.current?.pause();
        onClose();
      }}
      header={<SheetHeader title="Tag speakers" kind="Listen" path={`${participants.length} ${participants.length === 1 ? "speaker" : "speakers"}`} />}
      footer={
        <>
          {error && (
            <p role="alert" className="mb-2 text-sm text-danger">
              {error}
            </p>
          )}
          <Button className="w-full !h-10 !text-sm" busy={busy} disabled={!changes.length} onClick={() => void save()}>
            {changes.length ? `Save ${changes.length} ${changes.length === 1 ? "change" : "changes"}` : "Save"}
          </Button>
        </>
      }
    >
      <ul className="!m-0 !list-none !p-0 border-t border-border">
        {participants.map((p) => {
          const typed = names[p.speaker_id] ?? "";
          const removing = untag.has(p.speaker_id);
          const matches = !p.is_tagged || removing ? people.filter((x) => x.name.toLowerCase().includes(typed.trim().toLowerCase())).slice(0, 6) : [];
          return (
            <li key={p.speaker_id} className="border-b border-border px-4 py-3" data-testid="speaker-row">
              <div className="flex min-h-[52px] items-center gap-3">
                <button
                  type="button"
                  aria-label={`Play a snippet of ${p.display_name}`}
                  disabled={!p.snippet_url}
                  onClick={() => p.snippet_url && play(p.speaker_id, p.snippet_url)}
                  className="flex h-8 w-8 flex-none items-center justify-center rounded-full border border-border-light text-text-primary disabled:opacity-40"
                >
                  {playing === p.speaker_id ? <Pause size={14} /> : <Play size={14} />}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="mb-1 truncate font-mono text-xs text-text-muted">{p.is_tagged ? "Tagged" : p.speaker_id}</div>
                  {p.is_tagged && !removing ? (
                    <div className="truncate text-[16px] font-medium text-text-primary">{p.display_name}</div>
                  ) : (
                    <input
                      aria-label={`Name for ${p.speaker_id}`}
                      value={typed}
                      onChange={(e) => setNames((cur) => ({ ...cur, [p.speaker_id]: e.target.value }))}
                      placeholder="Who is this?"
                      className="h-11 w-full rounded-lg border border-border-light bg-surface-panel px-3 text-[16px] text-text-primary placeholder:text-text-muted/70"
                    />
                  )}
                </div>
                {p.is_tagged && (
                  <button
                    type="button"
                    onClick={() => setUntag((cur) => (cur.has(p.speaker_id) ? new Set([...cur].filter((x) => x !== p.speaker_id)) : new Set(cur).add(p.speaker_id)))}
                    className="h-8 flex-none px-2 text-xs font-medium text-text-secondary"
                  >
                    {removing ? "Keep" : "Untag"}
                  </button>
                )}
              </div>
              {p.sample_text && !p.is_tagged && <p className="mt-1 line-clamp-2 pl-14 text-xs text-text-muted">“{p.sample_text}”</p>}
              {matches.length > 0 && (
                <div className="no-scrollbar mt-2 flex gap-2 overflow-x-auto pl-14">
                  {matches.map((person) => (
                    <button
                      key={person.id}
                      type="button"
                      onClick={() => {
                        setNames((cur) => ({ ...cur, [p.speaker_id]: person.name }));
                        setEmails((cur) => ({ ...cur, [p.speaker_id]: person.email ?? "" }));
                      }}
                      className="flex h-9 flex-none items-center rounded-full border border-border-light bg-surface-panel px-3 text-sm text-text-secondary"
                    >
                      {person.name}
                    </button>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
