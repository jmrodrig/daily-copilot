import type { SavedPrompt } from "../lib/chatApi";

/** The `/` menu above the composer: the space's saved prompts, filtered as you type. A row is 56px tall. */
export default function SlashPromptMenu({ prompts, total, active, onPick }: { prompts: SavedPrompt[]; total: number; active: number; onPick: (p: SavedPrompt) => void }) {
  return (
    <div
      role="listbox"
      aria-label="Slash commands"
      data-testid="slash-menu"
      className="chrome absolute inset-x-3 bottom-full z-20 mb-2 max-h-[min(300px,45vh)] overflow-y-auto rounded-[14px] border border-border-strong bg-surface-active p-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.6)]"
    >
      <div className="flex justify-between px-2.5 pb-1.5 pt-2 text-xs font-semibold tracking-[0.06em] text-text-muted">
        <span>SPACE PROMPTS</span>
        <span className="font-mono">{total}</span>
      </div>
      {prompts.length === 0 && <p className="px-2.5 pb-3 pt-1 text-sm text-text-muted">No saved prompt matches.</p>}
      {prompts.map((p, i) => (
        <button
          key={p.id}
          type="button"
          role="option"
          aria-selected={i === active}
          // The textarea keeps its focus (and the keyboard stays up) while a row is tapped.
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onPick(p)}
          className={`flex min-h-[56px] w-full flex-col justify-center gap-0.5 rounded-[10px] border px-2.5 py-1.5 text-left ${i === active ? "border-accent bg-accent/15" : "border-transparent active:bg-surface-hover"}`}
        >
          <span className="font-mono text-sm font-medium text-accent-soft">{p.command}</span>
          <span className="truncate text-sm text-text-secondary">{p.description || p.instruction.replace(/\s+/g, " ")}</span>
        </button>
      ))}
    </div>
  );
}
