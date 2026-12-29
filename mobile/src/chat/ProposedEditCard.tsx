import { useMemo, useState } from "react";

import { Check, Warning } from "../components/icons";
import { Spinner } from "../components/ui";
import type { Edit } from "../lib/chatApi";
import { diffCounts, diffLines, foldDiff, noteText, type DiffRow } from "../lib/diff";

/** Rows shown before "Show full diff". */
const COLLAPSED_ROWS = 14;

const ROW_STYLE = {
  same: { color: "#97A5AE" },
  add: { color: "#8BCB8F", background: "rgba(139,203,143,0.14)" },
  del: { color: "#E58A7B", background: "rgba(229,138,123,0.14)" },
} as const;
const MARK = { same: " ", add: "+", del: "−" } as const;

function DiffView({ rows }: { rows: DiffRow[] }) {
  return (
    <div className="overflow-hidden rounded-[10px] border border-border bg-background py-1 font-mono text-xs leading-5" role="group" aria-label="Changes">
      {rows.map((row, i) =>
        row.kind === "fold" ? (
          <div key={i} className="px-2.5 text-text-muted/80">
            ⋯ {row.count} unchanged line{row.count === 1 ? "" : "s"}
          </div>
        ) : (
          <div key={i} data-diff={row.kind} className="whitespace-pre-wrap break-words px-2.5" style={ROW_STYLE[row.kind]}>
            {MARK[row.kind]} {row.text}
          </div>
        ),
      )}
    </div>
  );
}

/**
 * A note edit Co-Pilot proposes in Ask-first mode: the file, a `+N −M` line diff, and Approve & Save / Reject. Approving
 * writes the note (POST /api/notes/apply-edit); a 409 says it changed on disk since Co-Pilot read it.
 */
export default function ProposedEditCard({ edit, onApprove, onReject, onOpenNote }: { edit: Edit; onApprove: () => void; onReject: () => void; onOpenNote: (path: string) => void }) {
  const { state } = edit.status;
  const isNew = edit.previous_content === null;
  const [full, setFull] = useState(false);
  const { rows, added, removed } = useMemo(() => {
    const lines = diffLines(isNew ? "" : noteText(edit.previous_content ?? "", edit.previous_frontmatter ?? {}), noteText(edit.content, edit.frontmatter));
    // A file's closing newline is not a line to show.
    const shown = [...lines];
    while (shown.length > 1 && shown[shown.length - 1].kind === "same" && shown[shown.length - 1].text === "") shown.pop();
    return { rows: foldDiff(shown), ...diffCounts(lines) };
  }, [edit, isNew]);
  const long = rows.length > COLLAPSED_ROWS;
  const shown = long && !full ? rows.slice(0, COLLAPSED_ROWS) : rows;
  const pending = state === "pending" || state === "error";
  const conflict = edit.status.state === "error" && !!edit.status.conflict;

  return (
    <div
      data-testid="proposed-edit"
      data-state={state}
      className="flex flex-col gap-2.5 rounded-[14px] border bg-surface-raised p-3"
      style={pending ? { borderColor: state === "error" ? "#EF6461" : "#F2B544", boxShadow: state === "error" ? undefined : "0 0 0 3px rgba(242,181,68,0.10)" } : { borderColor: "#25323B" }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold tracking-[0.06em]" style={{ color: pending ? "#F2B544" : "#97A5AE" }}>
          {isNew ? "PROPOSED NEW NOTE" : "PROPOSED NOTE EDIT"}
        </span>
        <span className="font-mono text-xs" aria-label={`${added} added, ${removed} removed`}>
          <span style={{ color: "#8BCB8F" }}>+{added}</span> <span style={{ color: "#E58A7B" }}>−{removed}</span>
        </span>
      </div>
      <div className="truncate rounded-lg border border-border-light bg-surface-panel px-2.5 py-1.5 font-mono text-xs text-text-primary select-text" title={edit.path}>
        {edit.path}
      </div>

      {state !== "rejected" && (
        <>
          <DiffView rows={shown} />
          {long && (
            <button type="button" aria-expanded={full} onClick={() => setFull((v) => !v)} className="-my-1 h-11 self-start px-1 text-sm font-medium text-accent">
              {full ? "Collapse" : `Show full diff (${rows.length - COLLAPSED_ROWS} more)`}
            </button>
          )}
        </>
      )}

      {edit.status.state === "error" && (
        <p role="alert" className="flex items-start gap-2 text-sm text-danger">
          <Warning size={16} className="mt-0.5 flex-none" />
          <span>{conflict ? "This note changed on disk since Co-Pilot read it, so nothing was saved. Ask Co-Pilot again to get a fresh edit." : `Couldn't save: ${edit.status.message}`}</span>
        </p>
      )}

      {pending && (
        <div className="flex gap-2">
          {!conflict && (
            <button type="button" onClick={onApprove} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-text-onAccent active:brightness-95">
              <Check size={16} />
              {state === "error" ? "Try again" : "Approve & Save"}
            </button>
          )}
          <button type="button" onClick={onReject} className={`flex h-11 items-center justify-center rounded-xl border border-border-light bg-surface-raised text-sm font-semibold text-text-primary active:bg-surface-active ${conflict ? "flex-1" : "w-[108px]"}`}>
            {conflict ? "Dismiss" : "Reject"}
          </button>
        </div>
      )}
      {state === "applying" && (
        <div role="status" className="flex h-11 items-center justify-center gap-2 rounded-xl bg-surface-active text-sm font-medium text-text-secondary">
          <Spinner size={14} />
          Saving…
        </div>
      )}
      {state === "applied" && (
        <button type="button" onClick={() => onOpenNote(edit.path)} className="flex h-11 items-center justify-center gap-2 rounded-xl border border-teal/50 bg-teal/10 text-sm font-semibold text-teal">
          <Check size={16} />
          Saved · Open note
        </button>
      )}
      {state === "rejected" && (
        <span className="inline-flex h-7 items-center self-start rounded-full border border-border-light px-2.5 font-mono text-xs text-text-muted">Rejected</span>
      )}
    </div>
  );
}
