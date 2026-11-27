import { NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type NodeViewProps } from "@tiptap/react";
import { useMemo, useState } from "react";

import { IllustrationCard } from "../illustrations/overlay/IllustrationCard";
import { parseIllustrationScene } from "../illustrations/schema/scene";
import { IllustrationBlock } from "./noteFormatting";

/** A drafting compass icon in a 16 × 16 box, for `/illustration` and the note toolbar. */
export function IllustrationIcon({ size = 16 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="8" cy="3.2" r="1.4" />
      <path d="M7.2 4.5 L3 13.5 M8.8 4.5 L13 13.5" />
      <path d="M4.2 10.2 C6.4 11.4 9.6 11.4 11.8 10.2" />
    </svg>
  );
}

/**
 * Renders a ```illustration fenced JSON block inside a note (read-only or draft editor).
 * Falls back gracefully to an inspectable error card if the JSON is malformed.
 */
export function IllustrationBlockView({
  value,
  editable,
  selected = false,
  onRemove,
}: {
  value: string;
  editable: boolean;
  selected?: boolean;
  onRemove?: () => void;
}) {
  const parsed = useMemo(() => parseIllustrationScene(value), [value]);
  const [showRaw, setShowRaw] = useState(false);

  if (!parsed.ok) {
    return (
      <div
        data-illustration-frame
        className={`my-4 rounded-xl border bg-surface-raised p-3 text-xs ${selected ? "border-accent" : "border-border-default"}`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-accent-soft">Invalid technical illustration JSON</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowRaw((v) => !v)}
              className="rounded border border-border-default px-2 py-0.5 text-[11px] text-text-secondary hover:bg-surface-hover hover:text-text-primary"
            >
              {showRaw ? "Hide raw JSON" : "Show raw JSON"}
            </button>
            {editable && onRemove && (
              <button
                type="button"
                onClick={onRemove}
                className="rounded border border-red-500/40 px-2 py-0.5 text-[11px] text-red-400 hover:bg-red-500/10"
              >
                Remove
              </button>
            )}
          </div>
        </div>
        <p className="mt-1 text-text-muted">{parsed.error}</p>
        {showRaw && (
          <pre className="mt-2 max-h-56 overflow-auto rounded border border-border-default bg-background p-2 font-mono text-[11px] text-text-secondary">
            {value}
          </pre>
        )}
      </div>
    );
  }

  return (
    <div data-illustration-frame>
      <IllustrationCard scene={parsed.scene} editable={editable} selected={selected} onRemove={onRemove} />
    </div>
  );
}

/**
 * TipTap node extension for ```illustration blocks in notes (see `IllustrationBlock` in `noteFormatting.ts`).
 * Owns its own pointer/keyboard events so zooming/panning never disturbs ProseMirror text selection.
 */
export const IllustrationNode = IllustrationBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(IllustrationNodeView, { stopEvent: () => true });
  },
});

function IllustrationNodeView({ node, editor, selected, deleteNode }: NodeViewProps) {
  const editable = useEditorState({ editor, selector: ({ editor: e }) => e.isEditable });
  const data = typeof node.attrs.data === "string" ? node.attrs.data : "";
  return (
    <NodeViewWrapper className="illustration-node">
      <IllustrationBlockView value={data} editable={editable} selected={selected} onRemove={deleteNode} />
    </NodeViewWrapper>
  );
}
