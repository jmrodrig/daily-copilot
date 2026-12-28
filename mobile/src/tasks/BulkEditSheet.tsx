import { useState } from "react";

import Sheet, { SheetHeader } from "../components/Sheet";
import { ChevronDown } from "../components/icons";
import { Button } from "../components/ui";
import { message } from "../lib/api";
import { usePeople } from "../lib/people";
import { useSpace } from "../lib/space";
import { allowedStatuses, commentRequested, PRIORITIES, STATUSES } from "../lib/tasksApi";
import { PRIORITY_LABELS, STATUS_LABELS, type TaskItem, type TaskPriority, type TaskStatus } from "../lib/types";
import { FieldLabel } from "./bits";
import { OptionSheet } from "./Pickers";

export type BulkChanges = { status?: TaskStatus; priority?: TaskPriority; project_id?: number | null; assignees?: string[]; comment?: string | null };

const sel = "h-12 w-full rounded-xl border border-border-light bg-surface-panel px-3 text-[16px] text-text-primary";

/**
 * Bulk edit: Status, Priority, Project, Assignees, each "No change" until touched; only changed fields are sent. A status
 * that asks for a comment (for any selected task) asks once, in this same sheet, for the whole batch.
 */
export default function BulkEditSheet({ tasks, onApply, onClose }: { tasks: TaskItem[]; onApply: (changes: BulkChanges) => Promise<void>; onClose: () => void }) {
  const { space, spaceId, projects } = useSpace();
  const { people } = usePeople(spaceId);
  const flow = space?.status_flow;
  const [status, setStatus] = useState<"" | TaskStatus>("");
  const [priority, setPriority] = useState<"" | TaskPriority>("");
  const [project, setProject] = useState<string>("");
  const [assignees, setAssignees] = useState<string[] | null>(null);
  const [picker, setPicker] = useState(false);
  const [step, setStep] = useState<"form" | "comment">("form");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState<"apply" | "skip" | "comment" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const targets = STATUSES.filter((s) => tasks.some((t) => allowedStatuses(flow, t.status).includes(s) && t.status !== s));
  const eligible = status ? tasks.filter((t) => allowedStatuses(flow, t.status).includes(status) && t.status !== status) : [];
  const needsComment = !!status && eligible.some((t) => commentRequested(flow, t.status, status));
  const changed = !!status || !!priority || project !== "" || assignees !== null;

  const run = async (text: string | null, which: "apply" | "skip" | "comment") => {
    setBusy(which);
    setError(null);
    try {
      const changes: BulkChanges = {};
      if (status) changes.status = status;
      if (priority) changes.priority = priority;
      if (project !== "") changes.project_id = project === "none" ? null : Number(project);
      if (assignees) changes.assignees = assignees;
      changes.comment = text;
      await onApply(changes);
      onClose();
    } catch (err) {
      setError(message(err));
      setBusy(null);
    }
  };

  if (step === "comment" && status)
    return (
      <Sheet label="Status change comment" onClose={onClose} header={<SheetHeader title={`Move ${eligible.length} to ${STATUS_LABELS[status]}`} kind="Comment" />}>
        <form
          className="border-t border-border px-4 pb-3 pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (comment.trim()) void run(comment, "comment");
          }}
        >
          <p className="mb-2 text-sm text-text-secondary">This move asks for a comment. One comment is added to each of the {eligible.length} tasks.</p>
          <textarea data-autofocus autoFocus aria-label="Comment" rows={3} value={comment} placeholder="Why are they moving?" onChange={(e) => setComment(e.target.value)} className="w-full rounded-xl border border-border-light bg-surface-panel px-3 py-2 text-text-primary" />
          {error && (
            <p role="alert" className="mt-2 text-sm text-danger">
              {error}
            </p>
          )}
          <div className="mt-3 grid grid-cols-3 gap-2">
            <Button tone="secondary" className="!px-2 !text-sm" disabled={!!busy} onClick={() => setStep("form")}>
              Cancel
            </Button>
            <Button tone="secondary" className="!px-2 !text-sm" busy={busy === "skip"} disabled={!!busy && busy !== "skip"} onClick={() => void run(null, "skip")}>
              Skip comment
            </Button>
            <Button type="submit" className="!px-2 !text-sm" busy={busy === "comment"} disabled={!comment.trim() || (!!busy && busy !== "comment")}>
              Move &amp; comment
            </Button>
          </div>
        </form>
      </Sheet>
    );

  return (
    <>
      <Sheet
        label="Bulk edit"
        onClose={onClose}
        header={<SheetHeader title={`${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}`} kind="Bulk edit" />}
        footer={
          <div className="pb-1">
            {error && (
              <p role="alert" className="mb-2 text-sm text-danger">
                {error}
              </p>
            )}
            <Button className="w-full" busy={busy === "apply"} disabled={!changed} onClick={() => (needsComment ? setStep("comment") : void run(null, "apply"))}>
              Apply{changed ? "" : " (nothing changed)"}
            </Button>
          </div>
        }
      >
        <div className="space-y-4 border-t border-border px-4 py-4">
          <div>
            <FieldLabel htmlFor="b-status">Status</FieldLabel>
            <select id="b-status" value={status} onChange={(e) => setStatus(e.target.value as "" | TaskStatus)} className={sel}>
              <option value="">No change</option>
              {targets.map((s) => {
                const some = tasks.filter((t) => allowedStatuses(flow, t.status).includes(s) && t.status !== s).length;
                return (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                    {some < tasks.length ? ` (${some} of ${tasks.length} can move)` : ""}
                  </option>
                );
              })}
            </select>
            {status && eligible.length < tasks.length && <p className="mt-1 text-sm text-accent">Some tasks can't move to {STATUS_LABELS[status]}; only {eligible.length} will.</p>}
            {needsComment && <p className="mt-1 text-sm text-text-muted">This move asks for a comment.</p>}
          </div>
          <div>
            <FieldLabel htmlFor="b-priority">Priority</FieldLabel>
            <select id="b-priority" value={priority} onChange={(e) => setPriority(e.target.value as "" | TaskPriority)} className={sel}>
              <option value="">No change</option>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABELS[p]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <FieldLabel htmlFor="b-project">Project</FieldLabel>
            <select id="b-project" value={project} onChange={(e) => setProject(e.target.value)} className={sel}>
              <option value="">No change</option>
              <option value="none">No project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <FieldLabel>Assignees</FieldLabel>
            <button type="button" aria-haspopup="dialog" onClick={() => setPicker(true)} className={`${sel} flex items-center gap-2 text-left`}>
              <span className={`min-w-0 flex-1 truncate ${assignees === null ? "text-text-muted" : ""}`}>{assignees === null ? "No change" : assignees.length ? assignees.join(", ") : "Unassigned"}</span>
              <ChevronDown size={16} className="flex-none text-text-muted" />
            </button>
          </div>
        </div>
      </Sheet>
      {picker && (
        <OptionSheet
          title="Assignees"
          kind="Bulk"
          mode="multi"
          searchable
          searchLabel="Search people"
          allowCustom="Search or type a name…"
          options={people.map((p) => ({ value: p.name, label: p.name }))}
          selected={assignees ?? []}
          note="Replaces everyone on the selected tasks."
          onApply={setAssignees}
          onClose={() => setPicker(false)}
        />
      )}
    </>
  );
}
