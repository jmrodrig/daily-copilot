import { useState } from "react";

import { useConnection, type ConnectionState } from "../lib/connection";
import { dismissTopLayer } from "../lib/platform";
import { useSpace } from "../lib/space";
import { AshlarMark, Chat, Check, ChevronDown, Notes, Tasks, Wifi } from "./icons";
import Sheet, { SheetHeader } from "./Sheet";

const STATUS: Record<ConnectionState, { label: string; color: string }> = {
  connected: { label: "tailnet", color: "#56C8A8" },
  reconnecting: { label: "reconnecting…", color: "#F2B544" },
  offline: { label: "offline", color: "#EF6461" },
};

/** The 8px dot, with a glyph per state so the state is never colour alone. */
function StatusDot({ state }: { state: ConnectionState }) {
  const { color } = STATUS[state];
  return (
    <span className="relative flex h-3 w-3 items-center justify-center" aria-hidden="true">
      {state === "offline" ? (
        <span className="block h-2 w-2 rounded-full" style={{ background: color }} />
      ) : (
        <span className={`block h-2 w-2 rounded-full ${state === "reconnecting" ? "animate-pulse2" : ""}`} style={{ background: color }} />
      )}
    </span>
  );
}

/** Top app bar (52px; the status-bar inset is the shell's padding above it): the mark with the connection status, and the space switcher. */
export function TopBar() {
  const { space, spaces } = useSpace();
  const state = useConnection();
  const [open, setOpen] = useState(false);
  const s = STATUS[state];
  return (
    <header className="chrome flex flex-none items-center gap-2 border-b border-border bg-surface-panel pl-3.5 pr-3" style={{ minHeight: 52 }}>
      <div className="flex flex-none items-center gap-2" aria-label={`Connection: ${s.label}`} data-testid="connection-status" data-state={state}>
        <AshlarMark size={28} />
        <span className="flex items-center gap-1.5 font-mono text-xs" style={{ color: s.color }}>
          <StatusDot state={state} />
          {s.label}
        </span>
      </div>
      <button
        type="button"
        aria-label="Switch space"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="ml-2 flex h-11 min-w-0 flex-1 items-center gap-2 rounded-[10px] border border-border-light bg-surface-raised px-3 text-left text-sm font-medium text-text-primary"
      >
        <span className="min-w-0 flex-1 truncate">{space?.name ?? (spaces.length ? "Choose space" : "Loading…")}</span>
        <span className="font-mono text-xs text-text-muted">SPACE</span>
        <ChevronDown size={16} className="flex-none text-text-muted" />
      </button>
      {open && <SpaceSheet onClose={() => setOpen(false)} />}
    </header>
  );
}

function SpaceSheet({ onClose }: { onClose: () => void }) {
  const { spaces, spaceId, setSpaceId, error, reload } = useSpace();
  return (
    <Sheet label="Switch space" onClose={onClose} header={<SheetHeader title="Spaces" kind="Switch" />}>
      <div className="border-t border-border pb-1" role="radiogroup" aria-label="Space">
        {error && !spaces.length && (
          <div className="p-4">
            <p className="text-text-primary">Couldn't load spaces</p>
            <p className="font-mono text-xs text-text-muted">{error}</p>
            <button type="button" className="mt-3 h-11 rounded-xl border border-border-light px-4 text-sm font-medium" onClick={reload}>
              Try again
            </button>
          </div>
        )}
        {spaces.map((s) => (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={s.id === spaceId}
            onClick={() => {
              setSpaceId(s.id);
              dismissTopLayer();
            }}
            className={`flex h-[52px] w-full items-center gap-3 px-4 text-left text-[16px] ${s.id === spaceId ? "bg-accent/10 text-accent" : "text-text-primary active:bg-surface-active"}`}
          >
            <span className="min-w-0 flex-1 truncate">{s.name}</span>
            {s.id === spaceId && <Check size={18} />}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

/** A 28px strip under the bar for the bad states only (a polite live region, so it is also announced). */
export function ConnectionBanner() {
  const state = useConnection();
  return (
    <div aria-live="polite" role="status" className="flex-none">
      {state !== "connected" && (
        <div
          data-testid="connection-banner"
          className="chrome flex h-7 items-center justify-center gap-2 overflow-hidden whitespace-nowrap border-b px-3 font-mono text-xs"
          style={{
            color: state === "offline" ? "#EF6461" : "#F2B544",
            borderColor: state === "offline" ? "rgba(239,100,97,0.4)" : "rgba(242,181,68,0.4)",
            background: state === "offline" ? "rgba(239,100,97,0.1)" : "rgba(242,181,68,0.08)",
          }}
        >
          <Wifi size={14} />
          {state === "offline" ? "offline · edits not saved · showing last loaded" : "reconnecting… · trying again"}
        </div>
      )}
    </div>
  );
}

export type Tab = "notes" | "tasks" | "copilot";
const TABS: { id: Tab; label: string; Icon: typeof Notes }[] = [
  { id: "notes", label: "Notes", Icon: Notes },
  { id: "tasks", label: "Tasks", Icon: Tasks },
  { id: "copilot", label: "Co-Pilot", Icon: Chat },
];

/** Bottom navigation (56px + bottom inset): icon and 12px label, a brass top indicator, a heavier icon when active. */
export function BottomNav({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  return (
    <nav aria-label="Primary" className="chrome flex flex-none border-t border-border bg-surface-panel" style={{ paddingBottom: "var(--sab)" }}>
      {TABS.map(({ id, label, Icon }) => {
        const on = tab === id;
        return (
          <button
            key={id}
            type="button"
            aria-current={on ? "page" : undefined}
            onClick={() => onTab(id)}
            className={`relative flex h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-medium ${on ? "text-accent" : "text-text-muted"}`}
          >
            {on && <span className="absolute left-[30%] right-[30%] top-[-1px] h-0.5 rounded-b-sm bg-accent" />}
            <Icon size={22} strokeWidth={on ? 2.3 : 1.6} />
            {label}
          </button>
        );
      })}
    </nav>
  );
}

/** Tasks and Co-Pilot: an honest placeholder, with the same eyebrow and title as Notes. */
export function Placeholder({ eyebrow, title, text, icon, hidden }: { eyebrow: string; title: string; text: string; icon: "tasks" | "chat"; hidden: boolean }) {
  const Icon = icon === "tasks" ? Tasks : Chat;
  return (
    <div className="scroll-y min-h-0 flex-1 px-4 pt-4" hidden={hidden}>
      <div className="chrome">
        <div className="text-xs font-semibold tracking-[0.06em] text-text-muted">{eyebrow}</div>
        <h1 className="text-[20px] font-semibold leading-[26px] text-text-primary">{title}</h1>
      </div>
      <div className="mt-16 flex flex-col items-center text-center">
        <Icon size={56} strokeWidth={1.2} className="text-text-muted" />
        <div className="mt-6 w-full max-w-sm rounded-xl border border-border bg-surface-raised p-4">
          <p className="text-[16px] text-text-secondary">{text}</p>
        </div>
      </div>
    </div>
  );
}
