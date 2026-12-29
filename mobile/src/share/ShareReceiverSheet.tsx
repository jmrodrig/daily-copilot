import { useEffect, useMemo, useRef, useState } from "react";

import { AshlarMark, Check, ChevronDown, ChevronRight, Close, Doc, Folder, Link as LinkIcon, Pdf, Search } from "../components/icons";
import Sheet from "../components/Sheet";
import { Button, Pill, ProjectDot, projectColor, projectOf, relativeTime, Spinner } from "../components/ui";
import { ApiError, fetchUrlMetadata, getJson, message, sendJson } from "../lib/api";
import { uploadChatFile, formatSize, type ChatAttachment } from "../lib/chatApi";
import { useConnection } from "../lib/connection";
import { isServerPath } from "../lib/localPaths";
import { dismissTopLayer } from "../lib/platform";
import { pillMarkdown } from "../lib/refs";
import type { SharedFile, SharedPayload } from "../lib/shareInbox";
import { useSpace } from "../lib/space";
import { fetchTags, matchesKeywords } from "../lib/tasksApi";
import type { NoteFile } from "../lib/types";
import { FolderList } from "../notes/ContentSheets";
import { InertPath } from "../notes/NoteMarkdown";
import { defaultFolder, fileStem } from "../notes/NewNoteSheet";
import { useNotesData } from "../notes/useNotesData";
import { OptionSheet } from "../tasks/Pickers";

const URL_RE = /https?:\/\/[^\s<>"')\]]+/i;
const cleanTag = (raw: string) => raw.trim().replace(/^#+/, "").trim().toLowerCase().replace(/\s+/g, "-");
const stemOfName = (name: string) => name.replace(/\.[^.]+$/, "");

/** The first web link in a share: its `url`, else one in its text (never a server path). */
export function sharedLink(payload: Pick<SharedPayload, "url" | "text">): string | null {
  for (const candidate of [payload.url, payload.text]) {
    if (!candidate || isServerPath(candidate.trim())) continue;
    const m = URL_RE.exec(candidate);
    if (m) return m[0].replace(/[.,;:!?]+$/, "");
  }
  return null;
}

/** The text of a share that isn't just its link. */
function sharedText(payload: Pick<SharedPayload, "url" | "text">, link: string | null): string {
  let text = payload.text?.trim() ?? "";
  if (link) text = text.replace(link, "").trim();
  return text;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** The markdown a share becomes: the comment, the link as a pill, any shared text, then images and file links. */
export function shareMarkdown(opts: { comment: string; link: string | null; linkTitle: string | null; text: string; uploaded: ChatAttachment[] }): string {
  const parts: string[] = [];
  if (opts.comment.trim()) parts.push(opts.comment.trim());
  if (opts.link) parts.push(pillMarkdown({ kind: "url", href: opts.link, label: opts.linkTitle || hostOf(opts.link) }));
  if (opts.text) parts.push(opts.text);
  const media = opts.uploaded.map((a) => (/^image\//i.test(a.content_type ?? "") ? `![${stemOfName(a.name)}](${a.url})` : `[${a.name}](${a.url})`));
  if (media.length) parts.push(media.join("\n\n"));
  return parts.join("\n\n");
}

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

type Mode = "new" | "append";

/**
 * What the OS share sheet (or a `?url=` address) hands over: a link, text, photos or a PDF. It shows the share, and saves it
 * as a new note or onto the end of an existing one; files go to the space's assets first.
 */
export default function ShareReceiverSheet({ payload, onClose, onSaved }: { payload: SharedPayload; onClose: () => void; onSaved: (path: string, spaceId: number) => void }) {
  const { spaces, spaceId: currentSpace } = useSpace();
  const online = useConnection() !== "offline";
  const [mode, setMode] = useState<Mode>("new");
  const [targetSpace, setTargetSpace] = useState(currentSpace);
  const targetName = spaces.find((s) => s.id === targetSpace)?.name ?? "Space";
  const { tree, recent, error: dataError } = useNotesData(targetSpace, 0);
  const [files, setFiles] = useState<SharedFile[]>(payload.files);

  const link = useMemo(() => sharedLink(payload), [payload]);
  const text = useMemo(() => sharedText(payload, link), [payload, link]);
  const serverPath = [payload.url, payload.text].find((v) => v && isServerPath(v.trim()))?.trim() ?? null;

  // The page's title, for a web link.
  const [linkTitle, setLinkTitle] = useState<string | null>(null);
  const [titleState, setTitleState] = useState<"idle" | "loading" | "fetched" | "none">(link ? "loading" : "idle");
  useEffect(() => {
    if (!link) return;
    let live = true;
    void fetchUrlMetadata(link).then((title) => {
      if (!live) return;
      setLinkTitle(title);
      setTitleState(title ? "fetched" : "none");
    });
    return () => {
      live = false;
    };
  }, [link]);

  // Photos' previews: object URLs, revoked as soon as they aren't shown.
  const previews = useMemo(() => files.map((f) => (/^image\//i.test(f.type) ? URL.createObjectURL(f.blob) : null)), [files]);
  useEffect(() => () => previews.forEach((u) => u && URL.revokeObjectURL(u)), [previews]);

  // ---- New note fields -------------------------------------------------------------------------------------------------
  const [title, setTitle] = useState<string | null>(null);
  const suggested = linkTitle || payload.title?.trim() || (files[0] ? stemOfName(files[0].name) : "") || (link ? hostOf(link) : "") || "Shared note";
  const noteTitle = title ?? suggested;
  const [folderChoice, setFolderChoice] = useState<string | null>(null);
  useEffect(() => setFolderChoice(null), [targetSpace]);
  const folder = folderChoice ?? defaultFolder(tree);
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [allTags, setAllTags] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void fetchTags(targetSpace).then((t) => live && setAllTags(t));
    return () => {
      live = false;
    };
  }, [targetSpace]);
  const [comment, setComment] = useState("");
  const addTag = (raw: string) => {
    const tag = cleanTag(raw);
    if (tag && !tags.includes(tag)) setTags((t) => [...t, tag]);
    setTagInput("");
  };
  const tagSuggestions = tagInput.trim() ? allTags.filter((t) => !tags.includes(t) && t.includes(cleanTag(tagInput))).slice(0, 5) : [];

  // ---- Existing note ---------------------------------------------------------------------------------------------------
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => setTarget(null), [targetSpace]);
  const matches = (recent ?? []).filter((n) => matchesKeywords(`${n.title} ${n.path} ${n.tags.join(" ")}`, query)).slice(0, 30);

  // ---- Save ------------------------------------------------------------------------------------------------------------
  const [picker, setPicker] = useState<"space" | "folder" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const uploaded = useRef<{ key: string; attachment: ChatAttachment }[]>([]);

  const stem = fileStem(noteTitle);
  const hasContent = !!(link || text || serverPath || files.length || comment.trim());
  const canSave = online && !busy && hasContent && (mode === "new" ? stem.length > 0 : !!target);

  const save = async () => {
    if (!canSave) return;
    setError(null);
    try {
      const attachments: ChatAttachment[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const key = `${targetSpace}:${f.name}:${f.size}:${i}`;
        let done = uploaded.current.find((u) => u.key === key)?.attachment;
        if (!done) {
          setBusy(`Uploading ${i + 1} of ${files.length}…`);
          done = await uploadChatFile(targetSpace, new File([f.blob], f.name, { type: f.type }));
          uploaded.current.push({ key, attachment: done });
        }
        attachments.push(done);
      }
      setBusy("Saving…");
      const body = shareMarkdown({ comment, link, linkTitle, text: [text, serverPath].filter(Boolean).join("\n\n"), uploaded: attachments });
      if (mode === "new") {
        const path = folder ? `${folder}/${stem}` : stem;
        const created = await sendJson<NoteFile>("POST", "/api/notes", { space_id: targetSpace, path, title: noteTitle.trim() });
        await sendJson("PUT", "/api/notes/file", { space_id: targetSpace, path: created.path, content: `${body}\n`, tags, state: "draft" });
        onSaved(created.path, targetSpace);
      } else {
        const note = await getJson<NoteFile>(`/api/notes/file?space_id=${targetSpace}&path=${encodeURIComponent(target!)}`);
        const section = `### Shared · ${stamp()}\n\n${body}`;
        const content = `${note.content.trimEnd()}${note.content.trim() ? "\n\n" : ""}${section}\n`;
        await sendJson("PUT", "/api/notes/file", { space_id: targetSpace, path: target, content });
        onSaved(target!, targetSpace);
      }
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? "A note with that name already exists in this folder. Change the title." : message(err));
      setBusy(null);
    }
  };

  if (picker === "space") {
    return (
      <OptionSheet
        title="Save to space"
        kind="Space"
        mode="single"
        options={spaces.map((s) => ({ value: String(s.id), label: s.name }))}
        selected={[String(targetSpace)]}
        onPick={(v) => v && setTargetSpace(Number(v))}
        onClose={() => setPicker(null)}
      />
    );
  }
  if (picker === "folder") {
    return (
      <Sheet
        key="folder-picker"
        full
        label="Choose folder"
        onClose={() => setPicker(null)}
        header={
          <div className="px-4 pb-3 pt-3">
            <h2 className="text-[16px] font-semibold leading-6 text-text-primary">Choose folder</h2>
            <div className="truncate font-mono text-xs text-text-muted">{folder || "Top level"}</div>
          </div>
        }
        footer={<Button className="w-full" onClick={() => dismissTopLayer()}>Use {folder ? folder.split("/").pop() : "Top level"}</Button>}
      >
        <div className="border-t border-border">
          <FolderList root={tree?.content ?? null} value={folder} onPick={setFolderChoice} />
        </div>
      </Sheet>
    );
  }

  const label = (text: string) => <div className="mb-1 text-xs font-semibold tracking-[0.06em] text-text-muted">{text}</div>;
  const field = "flex h-12 w-full items-center gap-2 rounded-[10px] border border-border-strong bg-surface-panel px-3 text-left";

  return (
    <Sheet
      tall
      label="Share to Daily Co-Pilot"
      onClose={onClose}
      header={
        <div className="flex h-[52px] items-center gap-2.5 pl-4 pr-1">
          <AshlarMark size={26} />
          <h2 className="min-w-0 flex-1 truncate text-[16px] font-semibold text-text-primary">Share to Daily Co-Pilot</h2>
          <button type="button" onClick={() => dismissTopLayer()} className="h-11 px-3.5 text-sm font-medium text-text-secondary">
            Cancel
          </button>
        </div>
      }
      footer={
        <>
          {error && (
            <p role="alert" className="mb-2 text-sm text-danger">
              {error}
            </p>
          )}
          {!online && (
            <p role="status" className="mb-2 font-mono text-xs text-danger">
              Offline · nothing is saved until you're back online.
            </p>
          )}
          <Button busy={!!busy} disabled={!canSave} onClick={() => void save()} className="mb-1 w-full">
            {busy ?? (mode === "new" ? "Create Note & Save" : "Append to Note")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 border-t border-border px-4 pb-3 pt-3">
        {/* What was shared. */}
        <div className="flex flex-col gap-2.5 rounded-xl border border-border-light bg-surface-panel p-3" data-testid="share-preview">
          {(link || serverPath || text) && (
            <div className="flex items-start gap-2.5">
              <span className="flex h-9 w-9 flex-none items-center justify-center rounded-[10px] border border-border-strong bg-surface-active text-accent">{link ? <LinkIcon size={18} /> : <Doc size={18} />}</span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                {link ? (
                  <>
                    <span className="break-words text-sm font-semibold text-text-primary">{linkTitle || payload.title || hostOf(link)}</span>
                    <span className="truncate font-mono text-xs text-text-muted">{link.replace(/^https?:\/\//, "")}</span>
                    {titleState === "fetched" && (
                      <span className="mt-1 flex items-center gap-1.5 font-mono text-xs text-teal">
                        <Check size={13} />
                        title fetched
                      </span>
                    )}
                    {titleState === "loading" && (
                      <span className="mt-1 flex items-center gap-1.5 font-mono text-xs text-text-muted">
                        <Spinner size={11} />
                        fetching title…
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    {payload.title && <span className="text-sm font-semibold text-text-primary">{payload.title}</span>}
                    {serverPath ? (
                      <span className="select-text">
                        <InertPath path={serverPath} />
                      </span>
                    ) : (
                      <span className="line-clamp-4 select-text whitespace-pre-wrap break-words text-sm text-text-secondary">{text}</span>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
          {link && text && <p className="line-clamp-3 select-text whitespace-pre-wrap break-words text-sm text-text-secondary">{text}</p>}
          {files.length > 0 && (
            <>
              <div className="no-scrollbar flex gap-2 overflow-x-auto" role="list" aria-label="Shared files">
                {files.map((f, i) => (
                  <div key={`${f.name}-${i}`} role="listitem" data-testid="share-file" className="relative flex-none">
                    <div className="flex h-[76px] w-[92px] items-center justify-center overflow-hidden rounded-[10px] border border-border-strong bg-surface-active">
                      {previews[i] ? <img src={previews[i]!} alt={f.name} className="h-full w-full object-cover" /> : <Pdf size={28} className="text-text-muted" />}
                    </div>
                    <div className="mt-1 w-[92px] truncate font-mono text-xs text-text-secondary">{stemOfName(f.name)}</div>
                    <div className="font-mono text-xs text-text-muted">{formatSize(f.size)}</div>
                    <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((all) => all.filter((_, j) => j !== i))} className="absolute -right-2 -top-2 flex h-11 w-11 items-center justify-center">
                      <span className="flex h-6 w-6 items-center justify-center rounded-full border border-border-strong bg-surface-raised text-text-primary shadow">
                        <Close size={12} />
                      </span>
                    </button>
                  </div>
                ))}
              </div>
              <p className="text-sm text-text-secondary">
                {files.length} file{files.length === 1 ? "" : "s"} will be uploaded to <span className="font-mono text-xs text-text-primary">content/.assets/</span>
              </p>
            </>
          )}
          {!link && !serverPath && !text && files.length === 0 && <p className="text-sm text-text-muted">Nothing to save: this share is empty.</p>}
        </div>

        {/* New note or existing. */}
        <div role="tablist" aria-label="Save as" className="flex rounded-xl border border-border-light bg-surface-panel p-1">
          {(
            [
              ["new", "Create new note"],
              ["append", "Add to existing note"],
            ] as const
          ).map(([id, text]) => (
            <button key={id} type="button" role="tab" aria-selected={mode === id} onClick={() => setMode(id)} className={`h-11 flex-1 rounded-[9px] text-sm font-semibold ${mode === id ? "bg-accent text-text-onAccent" : "text-text-secondary"}`}>
              {text}
            </button>
          ))}
        </div>

        <div className={mode === "new" ? "grid grid-cols-2 gap-2.5" : ""}>
          <div>
            {label("SPACE")}
            <button type="button" aria-label={`Space: ${targetName}`} onClick={() => setPicker("space")} className={field}>
              <span className="min-w-0 flex-1 truncate text-sm text-text-primary">{targetName}</span>
              <ChevronDown size={16} className="flex-none text-text-muted" />
            </button>
          </div>
          {mode === "new" && (
            <div>
              {label("FOLDER")}
              <button type="button" aria-label={`Folder: ${folder || "Top level"}`} onClick={() => setPicker("folder")} className={field}>
                <Folder size={16} className="flex-none text-text-muted" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-text-primary">{folder ? folder.split("/").join(" / ") : "Top level"}</span>
                <ChevronRight size={14} className="flex-none text-text-muted" />
              </button>
            </div>
          )}
        </div>
        {dataError && (
          <p role="alert" className="text-sm text-danger">
            Couldn't load {targetName}'s notes: {dataError}
          </p>
        )}

        {mode === "new" ? (
          <>
            <div>
              {label("NOTE TITLE")}
              <input aria-label="Note title" value={noteTitle} onChange={(e) => setTitle(e.target.value)} enterKeyHint="done" className="h-12 w-full rounded-[10px] border border-border-strong bg-surface-panel px-3 text-text-primary" />
            </div>
            <div>
              {label("TAGS · OPTIONAL")}
              <div className="flex min-h-12 flex-wrap items-center gap-1.5 rounded-[10px] border border-border-light bg-surface-panel px-2 py-1">
                {tags.map((t) => (
                  <span key={t} className="inline-flex h-8 items-center gap-1 rounded-full border border-border-strong bg-surface-active pl-2.5 font-mono text-xs text-text-secondary">
                    #{t}
                    <button type="button" aria-label={`Remove tag ${t}`} onClick={() => setTags((all) => all.filter((x) => x !== t))} className="flex h-11 w-8 items-center justify-center text-text-muted">
                      <Close size={12} />
                    </button>
                  </span>
                ))}
                <input
                  aria-label="Add tag"
                  value={tagInput}
                  placeholder="Add tag…"
                  autoCapitalize="none"
                  autoCorrect="off"
                  enterKeyHint="done"
                  onChange={(e) => (e.target.value.endsWith(",") ? addTag(e.target.value) : setTagInput(e.target.value))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addTag(tagInput);
                    }
                  }}
                  onBlur={() => tagInput.trim() && addTag(tagInput)}
                  className="h-10 min-w-[110px] flex-1 bg-transparent px-1 text-text-primary placeholder:text-text-muted"
                />
              </div>
              {tagSuggestions.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5" role="listbox" aria-label="Tag suggestions">
                  {tagSuggestions.map((t) => (
                    <button key={t} type="button" role="option" aria-selected={false} onPointerDown={(e) => e.preventDefault()} onClick={() => addTag(t)} className="h-11 rounded-full border border-border-light px-3 font-mono text-xs text-text-secondary">
                      #{t}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : (
          <div>
            {label("TARGET NOTE")}
            <div className="relative">
              <Search size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
              <input type="search" aria-label="Find a note" placeholder="Find a note…" value={query} onChange={(e) => setQuery(e.target.value)} className="h-12 w-full rounded-[10px] border border-border-strong bg-surface-panel pl-10 pr-3 text-text-primary" />
            </div>
            <div className="mt-2 flex max-h-[220px] flex-col gap-1.5 overflow-y-auto" role="listbox" aria-label="Notes">
              {!recent && !dataError && (
                <div className="flex justify-center p-4 text-text-muted">
                  <Spinner />
                </div>
              )}
              {matches.map((n) => {
                const on = target === n.path;
                const project = projectOf(n.path, tree?.content ?? null);
                const dir = n.path.split("/").slice(0, -1).join(" / ");
                return (
                  <button key={n.path} type="button" role="option" aria-selected={on} onClick={() => setTarget(n.path)} className={`flex min-h-[56px] items-center gap-2.5 rounded-[10px] border px-3 py-1.5 text-left ${on ? "border-accent bg-accent/10" : "border-border bg-surface-panel active:bg-surface-active"}`}>
                    <Doc size={18} className={`flex-none ${on ? "text-accent" : "text-text-muted"}`} />
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-[14px] ${on ? "font-semibold text-accent" : "text-text-primary"}`}>{n.title}</span>
                      <span className="flex items-center gap-1.5 font-mono text-xs text-text-muted">
                        {project && <ProjectDot color={projectColor(project, [])} />}
                        <span className="truncate">{dir || "Top level"}</span>
                        <span className="flex-none">· {relativeTime(n.modified)}</span>
                      </span>
                    </span>
                    {n.state === "draft" && <Pill tone="accent">draft</Pill>}
                    {on && <Check size={18} className="flex-none text-accent" />}
                  </button>
                );
              })}
              {recent && matches.length === 0 && <p className="px-1 py-3 text-sm text-text-muted">No notes match.</p>}
            </div>
          </div>
        )}

        <div>
          {label("COMMENT · OPTIONAL")}
          <textarea
            aria-label="Comment"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={3}
            placeholder={`Add a quick note or comment above the shared ${link ? "link" : files.length ? "photo" : "text"}…`}
            className="min-h-[76px] w-full resize-none rounded-[10px] border border-border-light bg-surface-panel px-3 py-2.5 text-text-primary placeholder:text-text-muted"
          />
        </div>
      </div>
    </Sheet>
  );
}
