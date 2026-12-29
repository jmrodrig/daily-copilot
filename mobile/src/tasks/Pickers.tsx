import { useMemo, useState, type ReactNode } from "react";

import Sheet, { SheetHeader } from "../components/Sheet";
import { Check, Search } from "../components/icons";
import { Button } from "../components/ui";
import { message } from "../lib/api";
import { useSpace } from "../lib/space";
import { allowedStatuses, commentRequested, matchesKeywords } from "../lib/tasksApi";
import CompactRichEditor from "../notes/CompactRichEditor";
import { STATUS_LABELS, statusColor, type TaskItem, type TaskStatus } from "../lib/types";

export type Opt = { value: string; label: string; sub?: string; swatch?: string; badge?: string; disabled?: boolean; /** More words the search also matches (a task's tags and assignees). */ keywords?: string };

/**
 * A picker sheet. `single` picks on tap (and closes); `multi` is checkbox rows with an Apply button. Closing from the sheet's
 * own buttons calls `onClose` (the parent hides it, and the unmount drops its history entry): a raw history.back() after an
 * await could race an unmount and pop the sheet underneath as well.
 */
export function OptionSheet({
  title,
  kind,
  options,
  selected,
  mode,
  onPick,
  onApply,
  onClose,
  searchable = false,
  searchLabel,
  allowCustom,
  clearLabel,
  empty = "Nothing to pick.",
  note,
  onCreateText,
}: {
  title: string;
  kind?: string;
  options: Opt[];
  selected: string[];
  mode: "single" | "multi";
  onPick?: (value: string | null) => void;
  onApply?: (values: string[]) => void;
  onClose: () => void;
  searchable?: boolean;
  searchLabel?: string;
  /** Lets the typed text be added as a value of its own (free-text assignees). */
  allowCustom?: string;
  /** Single mode: a first row that clears the value. */
  clearLabel?: string;
  empty?: string;
  note?: ReactNode;
  /** Single mode with `allowCustom`: a row that hands the typed text back (create a new task from it). */
  onCreateText?: (text: string) => void;
}) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>(selected);
  const [custom, setCustom] = useState<Opt[]>([]);
  const all = useMemo<Opt[]>(() => [...options, ...custom, ...selected.filter((v) => !options.some((o) => o.value === v)).map((v): Opt => ({ value: v, label: v }))].filter((o, i, a) => a.findIndex((x) => x.value === o.value) === i), [options, custom, selected]);
  const needle = q.trim().toLowerCase();
  // Every word of the search, in any order: "C7801 steel" and "steel C7801" find the same row.
  const list = all.filter((o) => matchesKeywords(`${o.label} ${o.sub ?? ""} ${o.badge ?? ""} ${o.keywords ?? ""}`, q, true));
  const canAdd = !!allowCustom && needle !== "" && !all.some((o) => o.label.toLowerCase() === needle);
  const toggle = (v: string) => setPicked((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]));

  const body = (
    <div className="border-t border-border">
      {searchable && (
        <div className="relative px-4 py-2">
          <Search size={18} className="pointer-events-none absolute left-7 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="search"
            aria-label={searchLabel ?? `Search ${title.toLowerCase()}`}
            placeholder={allowCustom ?? "Search…"}
            value={q}
            enterKeyHint="search"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canAdd && mode === "multi") {
                e.preventDefault();
                const v = q.trim();
                setCustom((c) => [...c, { value: v, label: v }]);
                setPicked((p) => [...p, v]);
                setQ("");
              }
            }}
            className="h-12 w-full rounded-xl border border-border-light bg-surface-panel pl-10 pr-3 text-text-primary"
          />
        </div>
      )}
      {note && <div className="px-4 pb-2 text-sm text-text-muted">{note}</div>}
      <div role={mode === "multi" ? "group" : "listbox"} aria-label={title}>
        {mode === "single" && clearLabel && (
          <button
            type="button"
            role="option"
            aria-selected={!selected.length}
            onClick={() => {
              onPick?.(null);
              onClose();
            }}
            className="flex h-[52px] w-full items-center gap-3 px-4 text-left text-[16px] text-text-muted active:bg-surface-active"
          >
            <span className="flex-1">{clearLabel}</span>
            {!selected.length && <Check size={18} className="text-accent" />}
          </button>
        )}
        {list.map((o) => {
          const on = mode === "multi" ? picked.includes(o.value) : selected.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              role={mode === "multi" ? "checkbox" : "option"}
              aria-checked={mode === "multi" ? on : undefined}
              aria-selected={mode === "single" ? on : undefined}
              disabled={o.disabled}
              onClick={() => {
                if (mode === "multi") return toggle(o.value);
                onPick?.(o.value);
                onClose();
              }}
              className={`flex min-h-[52px] w-full items-center gap-3 px-4 py-1.5 text-left text-[16px] active:bg-surface-active disabled:opacity-45 ${on && mode === "single" ? "bg-accent/10" : ""}`}
            >
              {mode === "multi" && (
                <span className={`flex h-[22px] w-[22px] flex-none items-center justify-center rounded-md border ${on ? "border-accent bg-accent text-text-onAccent" : "border-border-strong"}`}>{on && <Check size={14} />}</span>
              )}
              {o.swatch && <span className="block h-3 w-3 flex-none rounded-full" style={{ background: o.swatch }} />}
              <span className="min-w-0 flex-1">
                <span className={`block truncate ${on && mode === "single" ? "text-accent" : "text-text-primary"}`}>{o.label}</span>
                {o.sub && <span className="block truncate font-mono text-xs text-text-muted">{o.sub}</span>}
              </span>
              {o.badge && <span className="flex-none rounded-full border border-border-light px-2 font-mono text-xs text-text-muted">{o.badge}</span>}
              {mode === "single" && on && <Check size={18} className="flex-none text-accent" />}
            </button>
          );
        })}
        {canAdd && mode === "multi" && (
          <button
            type="button"
            onClick={() => {
              const v = q.trim();
              setCustom((c) => [...c, { value: v, label: v }]);
              setPicked((p) => [...p, v]);
              setQ("");
            }}
            className="flex h-[52px] w-full items-center gap-3 px-4 text-left text-[16px] text-accent active:bg-surface-active"
          >
            Add “{q.trim()}”
          </button>
        )}
        {canAdd && mode === "single" && onCreateText && (
          <button
            type="button"
            onClick={() => {
              onCreateText(q.trim());
              onClose();
            }}
            className="flex h-[52px] w-full items-center gap-3 px-4 text-left text-[16px] text-accent active:bg-surface-active"
          >
            <span className="truncate">Create “{q.trim()}” as a new task</span>
          </button>
        )}
        {!list.length && !canAdd && <p className="px-4 py-6 text-center text-sm text-text-muted">{empty}</p>}
      </div>
    </div>
  );

  return (
    <Sheet
      label={title}
      onClose={onClose}
      header={<SheetHeader title={title} kind={kind} />}
      footer={
        mode === "multi" ? (
          <div className="flex gap-3 pb-1">
            <Button tone="secondary" className="flex-1" onClick={() => setPicked([])}>
              Clear
            </Button>
            <Button
              className="flex-[2]"
              onClick={() => {
                onApply?.(picked);
                onClose();
              }}
            >
              Apply{picked.length ? ` (${picked.length})` : ""}
            </Button>
          </div>
        ) : undefined
      }
    >
      {body}
    </Sheet>
  );
}

/** Asks for one line of text (a view's name). The sheet closes when `onSubmit` resolves; a failure stays on screen. */
export function PromptSheet({
  title,
  kind,
  initial = "",
  placeholder,
  confirmLabel,
  onSubmit,
  onClose,
  secondary,
}: {
  title: string;
  kind?: string;
  initial?: string;
  placeholder?: string;
  confirmLabel: string;
  onSubmit: (value: string) => Promise<void> | void;
  onClose: () => void;
  secondary?: ReactNode;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!value.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value.trim());
      onClose();
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };
  return (
    <Sheet label={title} onClose={onClose} header={<SheetHeader title={title} kind={kind} />}>
      <form
        className="border-t border-border px-4 pb-3 pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input data-autofocus autoFocus aria-label="Name" value={value} maxLength={64} placeholder={placeholder} enterKeyHint="done" onChange={(e) => setValue(e.target.value)} className="h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-text-primary" />
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
        <div className="mt-3 flex gap-3">
          {secondary}
          <Button type="submit" busy={busy} disabled={!value.trim()} className="flex-1">
            {confirmLabel}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

/** A confirmation: states what will happen, with the destructive button last. */
export function ConfirmSheet({
  title,
  body,
  confirmLabel,
  danger = false,
  onConfirm,
  onClose,
}: {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet label={title} onClose={onClose} header={<SheetHeader title={title} />}>
      <div className="border-t border-border px-4 pb-3 pt-3">
        <div className="text-[16px] text-text-secondary">{body}</div>
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
        <div className="mt-4 flex gap-3">
          <Button tone="secondary" className="flex-1" onClick={() => onClose()}>
            Cancel
          </Button>
          <Button
            tone={danger ? "danger" : "primary"}
            busy={busy}
            className="flex-1"
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onConfirm();
                onClose();
              } catch (err) {
                setError(message(err));
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/**
 * Move one or more tasks to another status: the targets the space's status flow allows (for several tasks, any target one
 * of them may reach, with "n of m" where only some can), then, when the flow asks for one, the Status Change Comment dialog
 * (Cancel · Skip comment · Move & comment). One sheet, two steps, so Back and the scrim always close the whole move.
 */
export function StatusMoveSheet({
  tasks,
  onMove,
  onClose,
  title = "Move to",
}: {
  tasks: TaskItem[];
  onMove: (to: TaskStatus, eligible: TaskItem[], comment: string | null) => Promise<void> | void;
  onClose: () => void;
  title?: string;
}) {
  const { space, spaceId } = useSpace();
  const flow = space?.status_flow;
  const [target, setTarget] = useState<TaskStatus | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState<"skip" | "comment" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const single = tasks.length === 1 ? tasks[0] : null;
  const reach = (t: TaskItem) => allowedStatuses(flow, t.status);
  const statuses = (Object.keys(STATUS_LABELS) as TaskStatus[]).filter((s) => tasks.some((t) => reach(t).includes(s)));
  const eligibleFor = (s: TaskStatus) => tasks.filter((t) => reach(t).includes(s) && t.status !== s);

  const run = async (to: TaskStatus, text: string | null, which: "skip" | "comment" | null) => {
    setBusy(which);
    setError(null);
    try {
      await onMove(to, eligibleFor(to), text);
      onClose();
    } catch (err) {
      setError(message(err));
      setBusy(null);
    }
  };

  if (target) {
    const elig = eligibleFor(target);
    return (
      <Sheet label="Status change comment" onClose={onClose} header={<SheetHeader title={`Move to ${STATUS_LABELS[target]}`} kind="Comment" />}>
        <div className="border-t border-border px-4 pb-3 pt-3">
          <p className="mb-2 text-sm text-text-secondary">
            This move asks for a comment{elig.length > 1 ? ` (one comment is added to each of the ${elig.length} tasks)` : ""}.
          </p>
          <CompactRichEditor spaceId={spaceId} size="edit" label="Comment" placeholder="Why is it moving?" hideHeading autoFocus onChange={setComment} />
          {error && (
            <p role="alert" className="mt-2 text-sm text-danger">
              {error}
            </p>
          )}
          <div className="mt-3 grid grid-cols-3 gap-2">
            <Button tone="secondary" className="!px-2 !text-sm" onClick={() => onClose()} disabled={!!busy}>
              Cancel
            </Button>
            <Button tone="secondary" className="!px-2 !text-sm" busy={busy === "skip"} disabled={!!busy && busy !== "skip"} onClick={() => void run(target, null, "skip")}>
              Skip comment
            </Button>
            <Button className="!px-2 !text-sm" busy={busy === "comment"} disabled={!comment.trim() || (!!busy && busy !== "comment")} onClick={() => void run(target, comment, "comment")}>
              Move &amp; comment
            </Button>
          </div>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet label={title} onClose={onClose} header={<SheetHeader title={single ? single.title : `${tasks.length} tasks`} kind={title.toUpperCase()} />}>
      <div className="border-t border-border py-1.5 pb-2" role="listbox" aria-label={title}>
        {statuses.map((s) => {
          const current = !!single && single.status === s;
          const elig = eligibleFor(s);
          const needsComment = elig.some((t) => commentRequested(flow, t.status, s));
          const partial = !single && elig.length < tasks.length;
          const color = statusColor(space?.status_colors, s);
          return (
            <button
              key={s}
              type="button"
              role="option"
              aria-selected={current}
              disabled={current || elig.length === 0}
              onClick={() => (needsComment ? setTarget(s) : void run(s, null, null))}
              className="flex min-h-[52px] w-full items-center gap-3 px-4 py-1.5 text-left text-[16px] text-text-primary active:bg-surface-active disabled:opacity-50"
            >
              <span className="block h-3 w-3 flex-none rounded-full" style={{ background: color }} />
              <span className="min-w-0 flex-1">
                {STATUS_LABELS[s]}
                {partial && <span className="block font-mono text-xs text-text-muted">{elig.length} of {tasks.length} can move here</span>}
              </span>
              {current && <span className="flex-none font-mono text-xs text-text-muted">current</span>}
              {needsComment && !current && <span className="flex-none rounded-full border border-border-light px-2.5 py-0.5 font-mono text-xs text-text-muted">comment</span>}
            </button>
          );
        })}
        {error && (
          <p role="alert" className="px-4 py-2 text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}
