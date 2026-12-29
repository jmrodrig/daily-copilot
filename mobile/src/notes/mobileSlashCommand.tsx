import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Link as LinkIcon, Notes, Plus, Tasks as TasksIcon } from "../components/icons";

export type SlashKind = "task" | "link-task" | "link-note" | "web-link";
export type SlashItem = { kind: SlashKind; label: string; hint: string; keywords: string[]; icon: ReactNode };

/** The mobile-relevant subset of the desktop's "/" menu (no whiteboard, spreadsheet, pdf or listen). */
export const SLASH_ITEMS: SlashItem[] = [
  { kind: "task", label: "Task", hint: "Create a new task and insert it here", keywords: ["task", "todo", "action", "create", "new"], icon: <Plus size={20} /> },
  { kind: "link-task", label: "Link task", hint: "Reference an existing task", keywords: ["reference", "ref", "link", "task"], icon: <TasksIcon size={20} /> },
  { kind: "link-note", label: "Link note", hint: "Reference another note", keywords: ["note", "page", "link", "reference"], icon: <Notes size={20} /> },
  { kind: "web-link", label: "Web link", hint: "Insert a web link pill", keywords: ["url", "web", "link", "http"], icon: <LinkIcon size={20} /> },
];

export function filterSlash(query: string): SlashItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_ITEMS;
  return SLASH_ITEMS.filter((i) => i.label.toLowerCase().includes(q) || i.keywords.some((k) => k.startsWith(q)));
}

export type SlashState = { from: number; to: number; query: string; left: number; top: number; bottom: number };

/** Shared with the extension: a menu closed with Escape stays closed for that "/" until the caret leaves it. */
export type SlashControl = { dismissedFrom: number | null };

const TRIGGER = /(?:^|\s)\/([a-z0-9-]*)$/i;
const pluginKey = new PluginKey("mobileSlash");

/** The "/query" ending at the caret, or null: in a plain text block, not in code, and only after whitespace or the start. */
export function slashAtCaret(view: EditorView): Omit<SlashState, "left" | "top" | "bottom"> | null {
  const { selection } = view.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  if ($from.marks().some((m) => m.type.name === "code")) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
  const m = TRIGGER.exec(before);
  if (!m) return null;
  const len = m[1].length + 1;
  return { from: selection.from - len, to: selection.from, query: m[1].toLowerCase() };
}

/**
 * The `/` command for the phone: watches the caret for a `/query`, reports it (with screen coordinates) to the React menu,
 * and hands arrow, enter, tab and escape keys to it while it is open. No new packages: plain ProseMirror state.
 */
export function createSlashExtension(opts: { onState: (s: SlashState | null) => void; onKey: (e: KeyboardEvent) => boolean; control: SlashControl }) {
  let last = "null";
  const report = (view: EditorView) => {
    let next: SlashState | null = null;
    const hit = slashAtCaret(view);
    if (hit && view.hasFocus() && opts.control.dismissedFrom !== hit.from) {
      try {
        const c = view.coordsAtPos(hit.to);
        next = { ...hit, left: c.left, top: c.top, bottom: c.bottom };
      } catch {
        next = null;
      }
    }
    if (!hit) opts.control.dismissedFrom = null;
    const sig = JSON.stringify(next);
    if (sig !== last) {
      last = sig;
      opts.onState(next);
    }
  };
  return Extension.create({
    name: "mobileSlash",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: pluginKey,
          view: (v) => {
            report(v);
            return { update: report };
          },
          props: {
            handleKeyDown: (_view, event) => (last !== "null" ? opts.onKey(event) : false),
          },
        }),
      ];
    },
    onBlur() {
      // A tap on a menu row never blurs (pointerdown is prevented there); a real blur closes the menu.
      if (last !== "null") {
        last = "null";
        opts.onState(null);
      }
    },
  });
}

/** The floating list. Rows are 44px, tapped without taking focus from the editor, and kept inside the visual viewport. */
export function SlashMenu({
  state,
  onPick,
  onDismiss,
  keyRef,
  bottomInset = 64,
}: {
  state: SlashState;
  onPick: (item: SlashItem) => void;
  onDismiss: () => void;
  keyRef: MutableRefObject<(e: KeyboardEvent) => boolean>;
  /** Room kept free at the bottom of the visible area for the formatting toolbar. */
  bottomInset?: number;
}) {
  const items = filterSlash(state.query);
  const [index, setIndex] = useState(0);
  const [, bump] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(items.length * 44 + 12);
  useEffect(() => setIndex(0), [state.query]);
  useLayoutEffect(() => {
    if (box.current) setHeight(box.current.offsetHeight);
  }, [items.length]);
  useEffect(() => {
    const vv = window.visualViewport;
    const on = () => bump((n) => n + 1);
    vv?.addEventListener("resize", on);
    vv?.addEventListener("scroll", on);
    return () => {
      vv?.removeEventListener("resize", on);
      vv?.removeEventListener("scroll", on);
    };
  }, []);

  keyRef.current = (e) => {
    if (!items.length) return false;
    if (e.key === "ArrowDown") setIndex((i) => (i + 1) % items.length);
    else if (e.key === "ArrowUp") setIndex((i) => (i - 1 + items.length) % items.length);
    else if (e.key === "Enter" || e.key === "Tab") onPick(items[Math.min(index, items.length - 1)]);
    else if (e.key === "Escape") onDismiss();
    else return false;
    e.preventDefault();
    return true;
  };

  if (!items.length) return null;
  const vv = window.visualViewport;
  const vTop = vv?.offsetTop ?? 0;
  const vH = vv?.height ?? window.innerHeight;
  const vW = vv?.width ?? window.innerWidth;
  const vLeft = vv?.offsetLeft ?? 0;
  const width = Math.min(300, vW - 16);
  const left = Math.min(Math.max(state.left, vLeft + 8), vLeft + vW - 8 - width);
  // Below the caret if it fits above the toolbar; otherwise above the caret line. Always inside the visible area.
  const floor = vTop + vH - bottomInset;
  let top = state.bottom + 6;
  if (top + height > floor) top = state.top - height - 6;
  top = Math.min(Math.max(top, vTop + 8), Math.max(vTop + 8, floor - height));

  return createPortal(
    <div
      ref={box}
      role="listbox"
      aria-label="Insert"
      data-testid="slash-menu"
      className="slash-menu chrome animate-sheet-in rounded-xl border border-border-light bg-surface-raised p-1.5 shadow-2xl"
      style={{ left, top, width }}
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
    >
      {items.map((item, i) => (
        <button
          key={item.kind}
          type="button"
          role="option"
          aria-selected={i === index}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onPick(item)}
          className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-1 text-left ${i === index ? "bg-accent/15" : "active:bg-surface-active"}`}
        >
          <span className={i === index ? "text-accent" : "text-text-muted"}>{item.icon}</span>
          <span className="min-w-0 flex-1">
            <span className="block text-[16px] leading-5 text-text-primary">{item.label}</span>
            <span className="block truncate text-xs text-text-muted">{item.hint}</span>
          </span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
