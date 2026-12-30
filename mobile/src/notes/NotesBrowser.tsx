import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";

import { Bolt, ChevronLeft, ChevronRight, Clock, Close, Doc, Dots, Folder, LayoutGrid, Mic, NotePlus, Plus, Search, TreeIcon } from "../components/icons";
import { Pill, ProjectDot, projectColor, projectOf, relativeTime, tint, useLongPress } from "../components/ui";
import { getJson } from "../lib/api";
import { apiUrl } from "../lib/platform";
import { dismissTopLayer, useLayerHistory, useVisualViewportHeight } from "../lib/platform";
import { useSpace } from "../lib/space";
import type { FolderNode, NotePreviewItem, NoteRecent, NoteSummary } from "../lib/types";
import { ContentSheets, type Overlay, type Target } from "./ContentSheets";
import MeetingSetupSheet from "./MeetingSetupSheet";
import NewNoteSheet from "./NewNoteSheet";
import { countNotes, resolveFolder, useCurrentFolder, useNotesData } from "./useNotesData";

export type NotesBrowserHandle = { scrollToTop: () => void };
type NotesView = "tree" | "cards" | "recent";

/** Notes tab: Tree and Recent views, search, and the content action sheets. */
const NotesBrowser = forwardRef<
  NotesBrowserHandle,
  { version: number; onOpenNote: (path: string, edit: boolean, focusBody?: boolean) => void; onQuickNote: (folder: string) => void; hidden: boolean; inert: boolean }
>(function NotesBrowser({ version, onOpenNote, onQuickNote, hidden, inert }, ref) {
  const { spaceId, projects, space } = useSpace();
  const { tree, recent, error, loading, reload } = useNotesData(spaceId, version);
  const root = tree?.content ?? null;
  const [currentPath, setCurrentPath] = useCurrentFolder(spaceId);
  const resolved = useMemo(() => (root ? resolveFolder(root, currentPath) : null), [root, currentPath]);
  const viewKey = `copilot.mobile.notesView.${spaceId}`;
  const readView = (): NotesView => {
    try {
      const v = localStorage.getItem(viewKey);
      return v === "cards" || v === "recent" ? v : "tree";
    } catch {
      return "tree";
    }
  };
  const [view, setViewState] = useState<NotesView>(readView);
  useEffect(() => setViewState(readView()), [viewKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const setView = (v: NotesView) => {
    setViewState(v);
    try {
      localStorage.setItem(viewKey, v);
    } catch {
      /* private mode: the choice just doesn't persist */
    }
  };
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [rawQuery, setRawQuery] = useState("");
  const [query, setQuery] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [tagError, setTagError] = useState(false);
  // The create menu: a speed dial over the brass button. Back, Escape and a tap outside close it before anything else.
  const [dialOpen, setDialOpen] = useState(false);
  const fab = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const vvh = useVisualViewportHeight();
  const closeDial = () => setDialOpen(false);
  useLayerHistory(dialOpen, closeDial);
  useEffect(() => {
    if (dialOpen) firstItem.current?.focus({ preventScroll: true });
    else if (document.activeElement === document.body || document.activeElement === firstItem.current) fab.current?.focus({ preventScroll: true });
  }, [dialOpen]);
  useEffect(() => {
    if (hidden || inert) setDialOpen(false);
  }, [hidden, inert]);
  const pick = (action: () => void) => {
    // Leave the menu's history entry first, then act: the sheet or note opened next owns the next entry.
    setDialOpen(false);
    action();
  };
  // A short viewport means the keyboard is up while searching: the button would ride over it.
  const hideFab = searchFocused && vvh < 560;

  useImperativeHandle(ref, () => ({ scrollToTop: () => scroller.current?.scrollTo({ top: 0, behavior: "smooth" }) }));

  useEffect(() => {
    const t = setTimeout(() => setQuery(rawQuery), 200);
    return () => clearTimeout(t);
  }, [rawQuery]);

  // The tag row shows while the last word is a `#`.
  const lastWord = rawQuery.split(/\s+/).pop() ?? "";
  const tagMode = lastWord.startsWith("#");
  useEffect(() => {
    if (!tagMode || allTags.length) return;
    getJson<string[]>(`/api/spaces/${spaceId}/tags`)
      .then((list) => {
        setAllTags(list);
        setTagError(false);
      })
      .catch(() => setTagError(true));
  }, [tagMode, spaceId, allTags.length]);
  useEffect(() => {
    setAllTags([]);
    setTags([]);
    setRawQuery("");
    setQuery("");
  }, [spaceId]);

  const words = query
    .split(/\s+/)
    .filter(Boolean)
    .filter((w) => !w.startsWith("#"));
  const hashWords = query
    .split(/\s+/)
    .filter((w) => w.startsWith("#") && w.length > 1)
    .map((w) => w.slice(1).toLowerCase());
  const needle = words.join(" ").toLowerCase();
  const searching = needle.length > 0 || tags.length > 0 || hashWords.length > 0;

  const results = useMemo(() => {
    if (!searching || !recent) return [];
    const wanted = [...tags.map((t) => t.toLowerCase()), ...hashWords];
    return recent.filter((n) => {
      const noteTags = n.tags.map((t) => t.toLowerCase());
      if (!wanted.every((w) => noteTags.some((t) => t.includes(w)))) return false;
      return (
        !needle ||
        n.title.toLowerCase().includes(needle) ||
        n.path.toLowerCase().includes(needle) ||
        noteTags.some((t) => t.includes(needle)) ||
        (n.preview ?? []).some((p) => `${p.text ?? ""} ${p.alt ?? ""}`.toLowerCase().includes(needle))
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, recent, tags, query]);

  const suggestions = tagMode ? allTags.filter((t) => t.toLowerCase().includes(lastWord.slice(1).toLowerCase()) && !tags.includes(t)).slice(0, 24) : [];

  const addTag = (tag: string) => {
    setTags((cur) => (cur.includes(tag) ? cur : [...cur, tag]));
    const words = rawQuery.split(/\s+/);
    words.pop();
    setRawQuery(words.join(" "));
  };

  const ctx = {
    spaceId,
    tree,
    setOverlay,
    changed: () => void reload(),
    openNote: onOpenNote,
  };

  // Closes the dial the way Back would, so its history entry goes with it.
  const dismissDial = () => dismissTopLayer();

  const openActions = (target: Target) => setOverlay({ k: "actions", target });

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" hidden={hidden} {...(inert ? ({ inert: "" } as object) : {})}>
      <div ref={scroller} className="scroll-y min-h-0 flex-1" data-testid="notes-scroll">
        <div className="chrome flex items-end justify-between gap-3 px-4 pt-3">
          <div>
            <div className="text-xs font-semibold tracking-[0.06em] text-text-muted">KNOWLEDGE BASE</div>
            <h1 className="text-[20px] font-semibold leading-[26px] text-text-primary">Notes</h1>
          </div>
          {!searching && (
            <div role="tablist" aria-label="Notes view" className="flex h-8 flex-none overflow-hidden rounded-lg border border-border-light bg-surface-panel">
              {(["tree", "cards", "recent"] as const).map((v) => {
                const label = v === "tree" ? "Tree" : v === "cards" ? "Cards" : "Recent";
                return (
                  <button
                    key={v}
                    type="button"
                    role="tab"
                    aria-label={label}
                    title={label}
                    aria-selected={view === v}
                    onClick={() => setView(v)}
                    className={`flex h-8 w-9 items-center justify-center ${v !== "tree" ? "border-l border-border-light" : ""} ${view === v ? "bg-accent/15 text-accent" : "text-text-secondary"}`}
                  >
                    {v === "tree" ? <TreeIcon size={18} /> : v === "cards" ? <LayoutGrid size={18} /> : <Clock size={18} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="sticky top-0 z-10 space-y-2 bg-background px-4 pb-1.5 pt-2">
          <div className="relative">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
            <input
              type="search"
              value={rawQuery}
              onChange={(e) => setRawQuery(e.target.value)}
              enterKeyHint="search"
              inputMode="search"
              autoComplete="off"
              autoCorrect="off"
              aria-label="Search notes or tags"
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              placeholder="Search notes or #tags…"
              className="h-9 w-full appearance-none rounded-[10px] border border-border-light bg-surface-raised pl-9 pr-9 !leading-[20px] text-text-primary placeholder:text-text-muted [&::-webkit-search-cancel-button]:hidden"
            />
            {(rawQuery || tags.length > 0) && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setRawQuery("");
                  setQuery("");
                  setTags([]);
                }}
                className="absolute right-0 top-0 flex h-9 w-9 items-center justify-center text-text-muted"
              >
                <Close size={16} />
              </button>
            )}
          </div>

          {tags.length > 0 && (
            <div className="flex flex-wrap gap-2" aria-label="Selected tags">
              {tags.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTags((cur) => cur.filter((x) => x !== t))}
                  aria-label={`Remove tag ${t}`}
                  className="flex h-7 items-center gap-1.5 rounded-full border border-accent/60 bg-accent/10 pl-3 pr-2 font-mono text-xs text-accent"
                >
                  #{t}
                  <Close size={14} />
                </button>
              ))}
            </div>
          )}

          {tagMode && (
            <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4" role="listbox" aria-label="Tags">
              {suggestions.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => addTag(t)}
                  className="flex h-8 flex-none items-center rounded-full border border-border-light bg-surface-raised px-3 font-mono text-xs text-text-secondary"
                >
                  #{t}
                </button>
              ))}
              {!suggestions.length && <span className="flex h-8 items-center text-sm text-text-muted">{tagError ? "Couldn't load tags" : allTags.length ? "No matching tags" : "Loading tags…"}</span>}
            </div>
          )}
        </div>

        <div className="px-4 pb-32">
          {error && !tree && <LoadError message={error} onRetry={() => void reload()} />}
          {searching ? (
            <SearchResults results={results} loading={loading && !recent} needle={needle} count={results.length} root={root} onOpen={(n) => onOpenNote(n.path, n.state === "draft")} onLong={(n) => openActions({ kind: "note", note: n })} query={query || tags.map((t) => `#${t}`).join(" ")} projects={projects} />
          ) : view === "tree" ? (
            loading && !tree ? (
              <Skeleton rows={7} />
            ) : root ? (
              <TreeView resolved={resolved!} onNavigate={setCurrentPath} onNewNote={(folder) => setOverlay({ k: "newNote", folder })} onOpen={(n) => onOpenNote(n.path, n.state === "draft")} onActions={openActions} />
            ) : null
          ) : loading && !recent ? (
            <Skeleton rows={5} tall />
          ) : view === "cards" ? (
            <CardsView recent={recent ?? []} root={root} onOpen={(n) => onOpenNote(n.path, n.state === "draft")} onLong={(n) => openActions({ kind: "note", note: n })} />
          ) : recent ? (
            <RecentView recent={recent} root={root} onOpen={(n) => onOpenNote(n.path, n.state === "draft")} onLong={(n) => openActions({ kind: "note", note: n })} />
          ) : null}
        </div>
      </div>

      {dialOpen && <div className="absolute inset-0 z-20 animate-fade-in bg-background/70" data-testid="dial-scrim" onClick={() => dismissDial()} aria-hidden="true" />}
      {!hideFab && (
        <div className="absolute bottom-4 right-4 z-30 flex flex-col items-end gap-3" onKeyDown={(e) => e.key === "Escape" && dialOpen && (e.stopPropagation(), dismissDial())}>
          {dialOpen && (
            <div role="menu" aria-label="Create" className="flex flex-col items-end gap-3">
              {[
                { label: "Meeting minutes", Icon: Mic, run: () => setOverlay({ k: "meeting" }) },
                { label: "New note", Icon: NotePlus, run: () => setOverlay({ k: "newNote", folder: resolved?.current.path || undefined }) },
                { label: "Quick note", Icon: Bolt, run: () => onQuickNote(space?.default_folders?.quick_notes ?? "Inbox") },
              ].map(({ label, Icon, run }, i, all) => (
                <button
                  key={label}
                  ref={i === all.length - 1 ? firstItem : undefined}
                  type="button"
                  role="menuitem"
                  onClick={() => pick(run)}
                  className="animate-dial-in flex h-10 items-center gap-2.5 rounded-full border border-border-light bg-surface-raised pl-1.5 pr-4 shadow-2xl active:bg-surface-active"
                  style={{ animationDelay: `${(all.length - 1 - i) * 35}ms` }}
                >
                  <span className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-accent/15 text-accent">
                    <Icon size={16} />
                  </span>
                  <span className="text-sm font-medium text-text-primary">{label}</span>
                </button>
              ))}
            </div>
          )}
          <button
            ref={fab}
            type="button"
            aria-label={dialOpen ? "Close create menu" : "Create"}
            aria-haspopup="menu"
            aria-expanded={dialOpen}
            onClick={() => (dialOpen ? dismissDial() : setDialOpen(true))}
            className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent text-text-onAccent shadow-[0_6px_20px_rgba(0,0,0,0.5)] active:brightness-90"
          >
            <Plus size={22} className={`transition-transform duration-150 ${dialOpen ? "rotate-45" : ""}`} />
          </button>
        </div>
      )}

      <ContentSheets overlay={overlay} ctx={ctx} />
      {overlay?.k === "meeting" && (
        <MeetingSetupSheet
          spaceId={spaceId}
          tree={tree}
          defaultFolder={space?.default_folders?.meeting_notes ?? "Meetings"}
          onClose={() => setOverlay(null)}
          onCreated={(path) => {
            setOverlay(null);
            void reload();
            onOpenNote(path, true, true);
          }}
        />
      )}
      {overlay?.k === "newNote" && (
        <NewNoteSheet
          spaceId={spaceId}
          tree={tree}
          folder={overlay.folder}
          onClose={() => setOverlay(null)}
          onCreated={(note) => {
            setOverlay(null);
            void reload();
            onOpenNote(note.path, true, true);
          }}
        />
      )}
    </div>
  );
});

export default NotesBrowser;

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="mt-6 rounded-xl border border-border-light bg-surface-raised p-4">
      <p className="text-[16px] text-text-primary">Couldn't load your notes</p>
      <p className="mt-1 break-words font-mono text-xs text-text-muted">{message}</p>
      <button type="button" onClick={onRetry} className="mt-3 h-11 rounded-xl border border-border-light px-4 text-sm font-medium text-text-primary">
        Try again
      </button>
    </div>
  );
}

function Skeleton({ rows, tall = false }: { rows: number; tall?: boolean }) {
  return (
    <div aria-busy="true" aria-label="Loading notes" data-testid="skeleton" className="space-y-3 pt-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={`flex animate-shimmer items-center gap-3 rounded-xl ${tall ? "h-[84px] border border-border bg-surface-raised p-3" : "h-12"}`}>
          <div className="h-5 w-5 flex-none rounded bg-surface-active" />
          <div className="flex-1 space-y-2">
            <div className="h-3.5 rounded bg-surface-active" style={{ width: `${70 - ((i * 13) % 35)}%` }} />
            {tall && <div className="h-3 w-1/3 rounded bg-surface-active" />}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---- Tree -------------------------------------------------------------------------------------------------------------

function TreeView({
  resolved,
  onNavigate,
  onNewNote,
  onOpen,
  onActions,
}: {
  resolved: ReturnType<typeof resolveFolder>;
  onNavigate: (path: string) => void;
  onNewNote: (folder: string) => void;
  onOpen: (note: NoteSummary) => void;
  onActions: (t: Target) => void;
}) {
  const { projects } = useSpace();
  const { current, crumbs, project } = resolved;
  const trail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = trail.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [current.path]);
  const empty = !current.folders.length && !current.notes.length;
  return (
    <>
      {crumbs.length > 0 && (
        <nav aria-label="Folder path" data-testid="folder-breadcrumbs" className="chrome mb-1 flex h-8 items-center gap-1 border-b border-border/60 pb-1">
          <button type="button" aria-label="Up one folder" onClick={() => onNavigate(crumbs.length > 1 ? crumbs[crumbs.length - 2].path : "")} className="flex h-7 w-7 flex-none items-center justify-center text-text-secondary">
            <ChevronLeft size={16} />
          </button>
          <div ref={trail} className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap text-xs">
            <button type="button" aria-label="All folders" onClick={() => onNavigate("")} className="flex-none px-1 text-text-secondary">
              All
            </button>
            {crumbs.map((c, i) => (
              <span key={c.path} className="flex flex-none items-center gap-1">
                <ChevronRight size={12} className="flex-none text-text-muted/60" />
                {i === crumbs.length - 1 ? (
                  <span aria-current="location" className="flex flex-none items-center gap-1.5 px-1 font-medium text-text-primary">
                    {c.is_project && <ProjectDot color={projectColor(c.name, projects)} />}
                    {c.name}
                  </span>
                ) : (
                  <button type="button" onClick={() => onNavigate(c.path)} className="flex flex-none items-center gap-1.5 px-1 text-text-secondary">
                    {c.is_project && <ProjectDot color={projectColor(c.name, projects)} />}
                    {c.name}
                  </button>
                )}
              </span>
            ))}
          </div>
          <button type="button" aria-label={`Actions for ${current.name}`} onClick={() => onActions({ kind: "folder", folder: current })} className="flex h-7 w-7 flex-none items-center justify-center text-text-secondary">
            <Dots size={16} />
          </button>
        </nav>
      )}
      <div role="tree">
        {empty && crumbs.length === 0 && <p className="mt-10 text-center text-text-muted">No notes yet. Tap + to write the first one.</p>}
        {empty && crumbs.length > 0 && (
          <div className="mt-8 flex flex-col items-center gap-2 text-center">
            <p className="text-sm text-text-muted">This folder is empty.</p>
            <button type="button" onClick={() => onNewNote(current.path)} className="h-9 rounded-lg border border-border-light px-3 text-sm font-medium text-accent">
              + New note here
            </button>
          </div>
        )}
        {current.folders.map((f) => (
          <FolderRow key={f.path} folder={f} color={f.is_project ? projectColor(f.name, projects) : null} onOpen={() => onNavigate(f.path)} onActions={() => onActions({ kind: "folder", folder: f })} />
        ))}
        {current.notes.map((n) => (
          <NoteRow key={n.path} note={n} project={project} projects={projects} gap={current.folders.length > 0} onOpen={() => onOpen(n)} onActions={() => onActions({ kind: "note", note: n })} />
        ))}
      </div>
    </>
  );
}

function FolderRow({ folder, color, onOpen, onActions }: { folder: FolderNode; color: string | null; onOpen: () => void; onActions: () => void }) {
  const press = useLongPress(onActions);
  return (
    <div className="chrome flex h-9 items-center" role="treeitem">
      <button type="button" {...press} onClick={press.guard(onOpen)} className="flex h-9 min-w-0 flex-1 items-center gap-2 text-left" aria-label={`${folder.name}, ${countNotes(folder)} notes`}>
        {color ? <ProjectDot color={color} /> : <Folder size={17} className="flex-none text-text-secondary" />}
        <span className={`min-w-0 truncate text-sm text-text-primary ${color ? "font-semibold" : "font-medium"}`}>{folder.name}</span>
        {color && (
          <span className="flex h-[22px] flex-none items-center rounded-full border px-2 text-xs" style={{ color, borderColor: color, background: tint(color) }}>
            Project
          </span>
        )}
        <span className="ml-auto flex-none font-mono text-xs text-text-muted">{countNotes(folder)}</span>
        <ChevronRight size={15} className="flex-none text-text-muted" />
      </button>
      <button type="button" aria-label={`Actions for ${folder.name}`} onClick={onActions} className="flex h-9 w-8 flex-none items-center justify-center text-text-secondary">
        <Dots size={16} />
      </button>
    </div>
  );
}

function StateBadge({ state }: { state: NoteSummary["state"] }) {
  return state === "draft" ? <Pill tone="accent">draft</Pill> : <Pill tone="muted">published</Pill>;
}

function NoteRow({ note, project, projects, gap, onOpen, onActions }: { note: NoteSummary; project: string | null; gap: boolean; projects: ReturnType<typeof useSpace>["projects"]; onOpen: () => void; onActions: () => void }) {
  const press = useLongPress(onActions);
  const color = project ? projectColor(project, projects) : null;
  return (
    <div className={`chrome flex min-h-[46px] items-center rounded-lg active:bg-surface-active ${gap ? "mt-1" : ""}`} role="treeitem">
      <button type="button" {...press} onClick={press.guard(onOpen)} className="flex min-h-[46px] min-w-0 flex-1 items-center gap-2.5 py-1.5 text-left">
        <Doc size={18} className="flex-none text-text-muted" />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate text-sm font-medium text-text-primary">{note.title}</span>
          <span className="flex gap-1.5">
            {project && color && <Pill color={color}>{project}</Pill>}
            <StateBadge state={note.state} />
          </span>
        </span>
        <ChevronRight size={16} className="flex-none text-text-muted" />
      </button>
      <button type="button" aria-label={`Actions for ${note.title}`} onClick={onActions} className="flex h-9 w-9 flex-none items-center justify-center text-text-secondary">
        <Dots size={16} />
      </button>
    </div>
  );
}

// ---- Recent -----------------------------------------------------------------------------------------------------------

function dayGroup(iso: string): "TODAY" | "YESTERDAY" | "EARLIER" {
  const d = new Date(iso);
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (d.getTime() >= start) return "TODAY";
  if (d.getTime() >= start - 86_400_000) return "YESTERDAY";
  return "EARLIER";
}

function RecentCard({ note, root, onOpen, onLong }: { note: NoteRecent; root: FolderNode | null; onOpen: () => void; onLong: () => void }) {
  const { projects } = useSpace();
  const press = useLongPress(onLong);
  const project = projectOf(note.path, root);
  const color = project ? projectColor(project, projects) : "#6B7A84";
  const folder = note.path.split("/").slice(0, -1).join("/");
  return (
    <button type="button" {...press} onClick={press.guard(onOpen)} data-card="" className="chrome block w-full rounded-xl border border-border bg-surface-raised p-2.5 text-left active:bg-surface-active">
      <span className="flex items-start gap-2">
        <span className="min-w-0 flex-1 text-[16px] font-medium leading-6 text-text-primary">{note.title}</span>
        {note.state === "draft" && <Pill tone="accent">draft</Pill>}
      </span>
      <span className="mt-1 flex items-center gap-2 font-mono text-xs text-text-muted">
        <ProjectDot color={color} />
        <span className="min-w-0 truncate">{folder || "Top level"}</span>
        <span className="ml-auto flex-none">{relativeTime(note.modified)}</span>
      </span>
      {note.tags.length > 0 && (
        <span className="mt-2 flex flex-wrap gap-1.5">
          {note.tags.slice(0, 4).map((t) => (
            <span key={t} className="inline-flex h-[22px] items-center rounded-full border border-border-light px-2 font-mono text-xs text-text-secondary">
              #{t}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

// ---- Cards (Google Keep style) ---------------------------------------------------------------------------------------

/** A rough height (px) used only to balance the two columns before layout. */
function estimateHeight(n: NoteRecent): number {
  let h = 20 + 18 + (n.tags.length || n.state === "draft" ? 28 : 0);
  for (const p of n.preview ?? []) h += p.kind === "image" ? 84 : p.kind === "text" ? 16 * Math.min(4, Math.ceil((p.text?.length ?? 0) / 28)) : 20;
  return Math.min(h, 220);
}

function SnapshotItem({ item }: { item: NotePreviewItem }) {
  switch (item.kind) {
    case "heading":
      return <span className="line-clamp-1 block text-xs font-semibold leading-[16px] text-text-primary">{item.text}</span>;
    case "text":
      return <span className="line-clamp-4 block break-words text-xs leading-[16px] text-text-secondary">{item.text}</span>;
    case "check":
      return (
        <span className="flex items-start gap-1.5 text-xs leading-[16px]" data-check={item.checked ? "done" : "open"}>
          <span aria-hidden="true" className={`mt-0.5 block h-3 w-3 flex-none rounded-[3px] border ${item.checked ? "border-accent bg-accent" : "border-border-strong"}`} />
          <span className={`min-w-0 break-words ${item.checked ? "text-text-muted line-through" : "text-text-secondary"}`}>{item.text}</span>
        </span>
      );
    case "bullet":
      return (
        <span className="flex gap-1.5 text-xs leading-[16px] text-text-secondary">
          <span aria-hidden="true">•</span>
          <span className="line-clamp-2 min-w-0 break-words">{item.text}</span>
        </span>
      );
    case "image":
      return item.src ? <img src={apiUrl(item.src)} alt={item.alt ?? ""} loading="lazy" className="block max-h-[84px] w-full rounded-md bg-surface-panel object-cover" /> : null;
    case "widget":
      return <span className="inline-flex items-center rounded border border-border-light bg-surface-panel px-1.5 py-0.5 font-mono text-xs text-text-muted">{item.text}</span>;
  }
}

function KeepCard({ note, root, onOpen, onLong }: { note: NoteRecent; root: FolderNode | null; onOpen: () => void; onLong: () => void }) {
  const { projects } = useSpace();
  const press = useLongPress(onLong);
  const project = projectOf(note.path, root);
  const preview = note.preview ?? [];
  const long = estimateHeight(note) >= 168 || preview.length >= 5;
  return (
    <button type="button" {...press} onClick={press.guard(onOpen)} data-testid="note-card" data-card="" className="chrome block w-full min-w-0 rounded-xl border border-border bg-surface-raised p-2.5 text-left active:bg-surface-active">
      <span className="line-clamp-2 block text-sm font-semibold leading-[18px] text-text-primary">{note.title}</span>
      {preview.length > 0 && (
        <span className="relative mt-1.5 block max-h-[128px] space-y-1 overflow-hidden">
          {preview.map((p, i) => (
            <SnapshotItem key={i} item={p} />
          ))}
          {long && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 block h-5 bg-gradient-to-t from-surface-raised to-transparent" />}
        </span>
      )}
      {(project || note.tags.length > 0 || note.state === "draft") && (
        <span className="mt-2 flex flex-wrap items-center gap-1">
          {project && <ProjectDot color={projectColor(project, projects)} />}
          {note.tags.slice(0, 3).map((t) => (
            <span key={t} className="inline-flex h-5 max-w-full items-center truncate rounded-full border border-border-light px-1.5 font-mono text-xs text-text-secondary">
              #{t}
            </span>
          ))}
          {note.tags.length > 3 && <span className="font-mono text-xs text-text-muted">+{note.tags.length - 3}</span>}
          {note.state === "draft" && <span className="font-mono text-xs text-accent">draft</span>}
        </span>
      )}
    </button>
  );
}

function CardsView({ recent, root, onOpen, onLong }: { recent: NoteRecent[]; root: FolderNode | null; onOpen: (note: NoteSummary) => void; onLong: (n: NoteSummary) => void }) {
  if (!recent.length) return <p className="mt-10 text-center text-text-muted">No notes yet. Tap + to write the first one.</p>;
  // Newest first; each card goes to the shorter column (ties: left).
  const cols: NoteRecent[][] = [[], []];
  const heights = [0, 0];
  recent.slice(0, 60).forEach((n) => {
    const c = heights[1] < heights[0] ? 1 : 0;
    cols[c].push(n);
    heights[c] += estimateHeight(n) + 8;
  });
  return (
    <div className="-mx-1 flex items-start gap-2 pt-1" data-testid="cards-view">
      {cols.map((list, i) => (
        <div key={i} className="flex min-w-0 flex-1 flex-col gap-2">
          {list.map((n) => (
            <KeepCard key={n.path} note={n} root={root} onOpen={() => onOpen(n)} onLong={() => onLong(n)} />
          ))}
        </div>
      ))}
    </div>
  );
}

function RecentView({ recent, root, onOpen, onLong }: { recent: NoteRecent[]; root: FolderNode | null; onOpen: (note: NoteSummary) => void; onLong: (n: NoteSummary) => void }) {
  if (!recent.length) return <p className="mt-10 text-center text-text-muted">No notes yet. Tap + to write the first one.</p>;
  const groups: Record<string, NoteRecent[]> = { TODAY: [], YESTERDAY: [], EARLIER: [] };
  recent.slice(0, 60).forEach((n) => groups[dayGroup(n.modified)].push(n));
  return (
    <div className="space-y-5 pt-1">
      {Object.entries(groups)
        .filter(([, list]) => list.length)
        .map(([label, list]) => (
          <section key={label} aria-label={label}>
            <h2 className="mb-2 font-mono text-xs font-medium tracking-[0.08em] text-text-muted">{label}</h2>
            <div className="space-y-2.5">
              {list.map((n) => (
                <RecentCard key={n.path} note={n} root={root} onOpen={() => onOpen(n)} onLong={() => onLong(n)} />
              ))}
            </div>
          </section>
        ))}
    </div>
  );
}

// ---- Search -----------------------------------------------------------------------------------------------------------

function Highlight({ text, needle }: { text: string; needle: string }) {
  if (!needle) return <>{text}</>;
  const at = text.toLowerCase().indexOf(needle);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-accent/25 px-0.5 text-accent-soft">{text.slice(at, at + needle.length)}</mark>
      {text.slice(at + needle.length)}
    </>
  );
}

function SearchResults({
  results,
  loading,
  needle,
  count,
  root,
  onOpen,
  onLong,
  query,
  projects,
}: {
  results: NoteRecent[];
  loading: boolean;
  needle: string;
  count: number;
  root: FolderNode | null;
  onOpen: (note: NoteSummary) => void;
  onLong: (n: NoteSummary) => void;
  query: string;
  projects: ReturnType<typeof useSpace>["projects"];
}) {
  if (loading) return <Skeleton rows={4} />;
  if (!count) {
    return (
      <div className="mt-12 text-center" data-testid="search-empty">
        <Search size={32} className="mx-auto text-text-muted" />
        <p className="mt-3 text-[16px] text-text-primary">No notes match “{query}”</p>
        <p className="mt-1 text-sm text-text-muted">Check the spelling, or search a #tag.</p>
      </div>
    );
  }
  return (
    <div>
      <p className="mb-1 font-mono text-xs text-text-muted" aria-live="polite">
        {count} {count === 1 ? "result" : "results"}
      </p>
      <ul>
        {results.map((n) => {
          const project = projectOf(n.path, root);
          const color = project ? projectColor(project, projects) : null;
          const folder = n.path.split("/").slice(0, -1).join("/");
          return (
            <li key={n.path} className="border-b border-border">
              <SearchRow note={n} folder={folder} color={color} needle={needle} onOpen={() => onOpen(n)} onLong={() => onLong(n)} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SearchRow({ note, folder, color, needle, onOpen, onLong }: { note: NoteRecent; folder: string; color: string | null; needle: string; onOpen: () => void; onLong: () => void }) {
  const press = useLongPress(onLong);
  return (
    <button type="button" {...press} onClick={press.guard(onOpen)} className="chrome flex min-h-[48px] w-full items-center gap-2.5 py-1.5 text-left">
      <Doc size={18} className="flex-none text-text-muted" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium text-text-primary">
          <Highlight text={note.title} needle={needle} />
        </span>
        <span className="flex items-center gap-2 font-mono text-xs text-text-muted">
          {color && <ProjectDot color={color} />}
          <span className="truncate">{folder || "Top level"}</span>
        </span>
      </span>
      <StateBadge state={note.state} />
    </button>
  );
}
