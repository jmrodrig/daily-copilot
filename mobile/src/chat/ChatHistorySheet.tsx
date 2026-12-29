import { useState } from "react";

import { Dots, Edit, Link as LinkIcon, Plus, Trash } from "../components/icons";
import Sheet, { SheetHeader, SheetRow } from "../components/Sheet";
import { isLinked, noteStem, type ChatThread } from "../lib/chatApi";
import { ConfirmSheet, PromptSheet } from "../tasks/Pickers";
import { LinkNotesSheet } from "./ChatSettingsSheets";

/** When a conversation was last active, e.g. "5m ago", "Yesterday" or "Mar 4". */
export function ago(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(Date.now()) - day(time)) / 86_400_000);
  if (days === 0) return `${Math.floor(minutes / 60)}h ago`;
  if (days === 1) return "Yesterday";
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

type Filter = "all" | "linked";

/**
 * The space's conversations, most recent first (the same list the desktop keeps): open one, start a new chat, and per
 * conversation Rename, Link notes and Delete.
 */
export default function ChatHistorySheet({
  threads,
  activeId,
  busy,
  onOpen,
  onNew,
  onRename,
  onLink,
  onDelete,
  onClose,
}: {
  threads: ChatThread[];
  activeId: string | null;
  /** The conversation being answered: it can't be deleted meanwhile. */
  busy: string | null;
  onOpen: (id: string) => void;
  onNew: () => void;
  onRename: (id: string, title: string) => void;
  onLink: (id: string, paths: string[]) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [menu, setMenu] = useState<string | null>(null);
  const [sub, setSub] = useState<"rename" | "link" | "delete" | null>(null);
  const linkedCount = threads.filter(isLinked).length;
  const list = filter === "linked" ? threads.filter(isLinked) : threads;
  const target = threads.find((t) => t.id === menu) ?? null;

  const pill = (id: Filter, label: string, n: number) => (
    <button
      type="button"
      role="tab"
      aria-selected={filter === id}
      onClick={() => setFilter(id)}
      className={`flex h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-medium ${filter === id ? "border-accent bg-accent/10 text-accent" : "border-border-light text-text-secondary"}`}
    >
      {label}
      <span className="font-mono text-xs">{n}</span>
    </button>
  );

  return (
    <>
      <Sheet tall label="Chat history" onClose={onClose} header={<SheetHeader title="Conversations" kind="Chat history" />}>
        <div className="flex items-center gap-2 border-t border-border px-4 py-2">
          <div role="tablist" aria-label="Filter conversations" className="flex flex-1 gap-2">
            {pill("all", "All", threads.length)}
            {pill("linked", "Linked", linkedCount)}
          </div>
          <button type="button" onClick={onNew} className="flex h-11 flex-none items-center gap-1 rounded-xl bg-accent px-3 text-sm font-semibold text-text-onAccent">
            <Plus size={16} />
            New chat
          </button>
        </div>
        {list.length === 0 && <p className="px-4 py-8 text-center text-sm text-text-muted">{filter === "linked" ? "No conversation is linked to a note yet." : "No conversations yet. Ask Co-Pilot something."}</p>}
        <ul>
          {list.map((t) => {
            const on = t.id === activeId;
            const links = t.linkedNotes?.length ?? 0;
            return (
              <li key={t.id} data-testid="thread-row" data-active={on} className={`flex items-stretch border-t border-border/70 ${on ? "bg-accent/10" : ""}`}>
                <button type="button" onClick={() => onOpen(t.id)} className="flex min-h-[60px] min-w-0 flex-1 flex-col justify-center gap-0.5 py-2 pl-4 text-left active:bg-surface-active">
                  <span className={`truncate text-[16px] ${on ? "font-semibold text-accent" : "text-text-primary"}`}>{t.title || "New chat"}</span>
                  <span className="flex items-center gap-2 font-mono text-xs text-text-muted">
                    {ago(t.updatedAt)} · {t.entries?.length ?? 0} msg{(t.entries?.length ?? 0) === 1 ? "" : "s"}
                    {links > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-border-light px-1.5 text-text-secondary" aria-label={`${links} linked note${links === 1 ? "" : "s"}`}>
                        <LinkIcon size={11} />
                        {links}
                      </span>
                    )}
                  </span>
                </button>
                <button type="button" aria-label={`Actions for ${t.title || "New chat"}`} onClick={() => setMenu(t.id)} className="flex w-12 flex-none items-center justify-center text-text-muted active:bg-surface-active">
                  <Dots size={20} />
                </button>
              </li>
            );
          })}
        </ul>
      </Sheet>

      {target && !sub && (
        <Sheet label="Conversation actions" onClose={() => setMenu(null)} header={<SheetHeader title={target.title || "New chat"} kind="Conversation" path={target.linkedNotes?.map(noteStem).join(" · ")} />}>
          <div className="border-t border-border pb-1">
            <SheetRow icon={<Edit size={20} />} label="Rename" onClick={() => setSub("rename")} />
            <SheetRow icon={<LinkIcon size={20} />} label="Link notes" onClick={() => setSub("link")} />
            <SheetRow icon={<Trash size={20} />} label="Delete" danger disabled={busy === target.id} onClick={() => setSub("delete")} />
          </div>
        </Sheet>
      )}
      {target && sub === "rename" && (
        <PromptSheet
          title="Rename conversation"
          kind="Rename"
          initial={target.title}
          confirmLabel="Rename"
          onSubmit={(title) => {
            onRename(target.id, title);
            setMenu(null);
          }}
          onClose={() => setSub(null)}
        />
      )}
      {target && sub === "link" && (
        <LinkNotesSheet
          linked={target.linkedNotes ?? []}
          onApply={(paths) => {
            onLink(target.id, paths);
            setMenu(null);
          }}
          onClose={() => setSub(null)}
        />
      )}
      {target && sub === "delete" && (
        <ConfirmSheet
          title="Delete this conversation?"
          body={
            <>
              “{target.title || "New chat"}” and its {target.entries?.length ?? 0} messages will be removed from this space, on the desktop too.
            </>
          }
          confirmLabel="Delete"
          danger
          onConfirm={() => {
            onDelete(target.id);
            setMenu(null);
          }}
          onClose={() => setSub(null)}
        />
      )}
    </>
  );
}
