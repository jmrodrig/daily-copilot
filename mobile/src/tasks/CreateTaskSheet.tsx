import { useEffect, useMemo, useRef, useState } from "react";

import Sheet, { SheetHeader } from "../components/Sheet";
import { ChevronDown, Close, Doc, Plus } from "../components/icons";
import { Button } from "../components/ui";
import { isNetworkError, message } from "../lib/api";
import { useSpace } from "../lib/space";
import { assigneesPatch, canCreateIn, fetchTags, PRIORITIES, STATUSES } from "../lib/tasksApi";
import { PRIORITY_LABELS, STATUS_LABELS, type CustomFieldDef, type CustomFieldValue, type Person, type TaskCreate, type TaskPriority, type TaskStatus } from "../lib/types";
import { prefillTaskFromFilters, type ViewFilters } from "../lib/views";
import { AvatarCluster, cell, CustomField, Field, spanCustomFields, SwitchRow, TogglePill } from "./bits";
import { OptionSheet } from "./Pickers";
import { NotePickerSheet } from "./TaskPicker";

const cleanTag = (raw: string) => raw.trim().replace(/^#+/, "").trim().toLowerCase().replace(/\s+/g, "-");

type Picker = { kind: "assignees" | "project" | "status" | "note" } | { kind: "field"; field: CustomFieldDef };

/**
 * The one way a task is added, from the list's `+ Add task to this list…` and the board's `+ Add card to <Column>…`. It opens
 * pre-filled from the view the button was pressed in (project, assignees, status, priority, tag, milestone, space fields,
 * dates), so the new task shows up there. Title, assignees and the space's fields are always on show; the rest is under
 * `More fields`, whose summary says what was pre-filled.
 */
export default function CreateTaskSheet({
  filters,
  lockedStatus,
  columnLabel,
  people,
  me,
  onCreate,
  onClose,
  initialTitle = "",
  initialNotePath = null,
  initialProjectId = null,
}: {
  filters: ViewFilters;
  /** The board column the card is being added to. */
  lockedStatus: TaskStatus | null;
  columnLabel?: string;
  people: Person[];
  me: Person | null;
  onCreate: (body: Omit<TaskCreate, "space_id">) => Promise<unknown>;
  onClose: () => void;
  /** Pre-filled from a note: the selected text, the note itself, and the project whose folder holds it. */
  initialTitle?: string;
  initialNotePath?: string | null;
  initialProjectId?: number | null;
}) {
  const { space, spaceId, projects } = useSpace();
  const initial = useMemo(() => prefillTaskFromFilters(filters, { space, me, lockedStatus }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [title, setTitle] = useState(initialTitle);
  const [assignees, setAssignees] = useState<string[]>(initial.assignees);
  const [fields, setFields] = useState<Record<string, CustomFieldValue>>(initial.custom_fields);
  const [projectId, setProjectId] = useState<number | null>(initialProjectId ?? initial.project_id);
  const [status, setStatus] = useState<TaskStatus>(initial.status);
  const [priority, setPriority] = useState<TaskPriority>(initial.priority);
  const [dates, setDates] = useState({ start: initial.start_date ?? "", due: initial.deadline ?? "" });
  const [tags, setTags] = useState<string[]>(initial.tags);
  const [milestone, setMilestone] = useState(initial.is_milestone);
  const [notePath, setNotePath] = useState<string | null>(initialNotePath);
  const [more, setMore] = useState(false);
  const [tagInput, setTagInput] = useState<string | null>(null);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const moreBox = useRef<HTMLDivElement>(null);

  const schema = space?.custom_fields_schema ?? [];
  const fullSpans = spanCustomFields(schema);
  const project = projects.find((p) => p.id === projectId) ?? null;
  const startAfterDue = !!dates.start && !!dates.due && dates.start > dates.due;
  const creatable = STATUSES.filter((s) => s !== "archived" && canCreateIn(space?.status_flow, s));

  useEffect(() => {
    void fetchTags(spaceId).then(setAllTags);
  }, [spaceId]);
  // Opening More fields brings it up to the top of the sheet, so what it holds is in view rather than below the fold.
  useEffect(() => {
    if (more) moreBox.current?.scrollIntoView({ block: "start", behavior: "auto" });
  }, [more]);

  // What was filled in for the user, one line, so it can stay collapsed.
  const summary = [
    project && `Project: ${project.code}`,
    status !== "todo" && `Status: ${STATUS_LABELS[status]}`,
    priority !== "normal" && `Priority: ${PRIORITY_LABELS[priority]}`,
    ...tags.map((t) => `#${t}`),
    milestone && "Milestone",
    dates.start && `Start ${dates.start}`,
    dates.due && `Due ${dates.due}`,
    notePath && "Note linked",
  ].filter(Boolean) as string[];

  const addTag = (raw: string) => {
    const t = cleanTag(raw);
    setTagInput(null);
    if (t && !tags.some((x) => x.toLowerCase() === t)) setTags((l) => [...l, t]);
  };
  const tagSuggestions = tagInput !== null ? allTags.filter((t) => !tags.includes(t.toLowerCase()) && t.toLowerCase().includes(cleanTag(tagInput))).slice(0, 12) : [];

  const setField = (f: CustomFieldDef, v: CustomFieldValue | null) =>
    setFields((cur) => {
      const next = { ...cur };
      if (v === null) delete next[f.id];
      else next[f.id] = v;
      return next;
    });

  const submit = async () => {
    if (!title.trim() || busy) return;
    if (startAfterDue) {
      setMore(true);
      setError("The start date is after the due date.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate({
        title: title.trim(),
        status,
        priority,
        project_id: projectId,
        ...assigneesPatch(assignees),
        start_date: dates.start || null,
        deadline: dates.due || null,
        tags,
        is_milestone: milestone,
        custom_fields: fields,
        ...(notePath ? { note_path: notePath } : {}),
      });
      onClose();
    } catch (err) {
      // Nothing typed is lost: the sheet stays as it was, with the reason.
      setError(isNetworkError(err) ? "No connection. Nothing was lost; try again." : message(err));
      setBusy(false);
    }
  };

  const heading = lockedStatus && columnLabel ? `New card · ${columnLabel}` : "New task";
  return (
    <>
      <Sheet
        tall
        label="New task"
        onClose={onClose}
        header={<SheetHeader title={heading} kind="Add" />}
        footer={
          <div className="pb-1">
            {error && (
              <p role="alert" className="mb-2 text-sm text-danger">
                {error}
              </p>
            )}
            <div className="flex gap-3">
              <Button tone="secondary" className="flex-1" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button className="flex-[2]" busy={busy} disabled={!title.trim()} onClick={() => void submit()}>
                Add task
              </Button>
            </div>
          </div>
        }
      >
        <div className="border-t border-border px-4 pb-4 pt-3">
          <label htmlFor="new-title" className="mb-1 block font-mono text-xs uppercase tracking-[0.06em] text-text-muted">
            Title
          </label>
          <input
            id="new-title"
            data-autofocus
            autoFocus
            value={title}
            placeholder="What needs doing?"
            enterKeyHint="done"
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submit();
              }
            }}
            className="h-10 w-full rounded-lg border border-border-light bg-surface-panel px-3 text-[16px] text-text-primary"
          />

          <div className="mt-3 grid grid-cols-2 gap-x-2.5 gap-y-2" data-testid="create-grid">
            <Field label="Assignees" span>
              <button type="button" className={cell} aria-label={`Assignees: ${assignees.join(", ") || "none"}`} aria-haspopup="dialog" onClick={() => setPicker({ kind: "assignees" })}>
                {assignees.length ? (
                  <>
                    <AvatarCluster names={assignees} people={people} max={4} />
                    <span className="min-w-0 flex-1 truncate">{assignees.join(", ")}</span>
                  </>
                ) : (
                  <span className="min-w-0 flex-1 text-text-muted">Unassigned</span>
                )}
                <ChevronDown size={16} className="flex-none text-text-muted" />
              </button>
            </Field>
            {schema.map((f, i) => (
              <CustomField key={f.id} fullSpan={fullSpans[i]} field={f} value={fields[f.id]} onSet={(v) => setField(f, v)} onPick={() => setPicker({ kind: "field", field: f })} />
            ))}
          </div>

          <div ref={moreBox} className="mt-4 scroll-mt-2 rounded-xl border border-border">
            <button type="button" aria-expanded={more} onClick={() => setMore((m) => !m)} className="flex min-h-10 w-full items-center gap-2 px-3 text-left">
              <span className="flex-none text-[16px] font-medium text-text-primary">More fields</span>
              <span className="min-w-0 flex-1 truncate text-right font-mono text-xs text-text-secondary" data-testid="more-summary">
                {summary.length ? summary.join(" · ") : "defaults"}
              </span>
              <ChevronDown size={16} className={`flex-none text-text-muted transition-transform ${more ? "rotate-180" : ""}`} />
            </button>
            {more && (
              <div className="grid grid-cols-2 gap-x-2.5 gap-y-2 border-t border-border px-3 pb-3 pt-3" data-testid="more-fields">
                <Field label="Project" span>
                  <button type="button" className={cell} aria-label={`Project: ${project?.code ?? "none"}`} aria-haspopup="dialog" onClick={() => setPicker({ kind: "project" })}>
                    {project ? (
                      <>
                        <span className="block h-2.5 w-2.5 flex-none rounded-full" style={{ background: project.color ?? "#6CB6EA" }} />
                        <span className="min-w-0 flex-1 truncate font-mono">{project.code}</span>
                      </>
                    ) : (
                      <span className="min-w-0 flex-1 text-text-muted">No project</span>
                    )}
                    <ChevronDown size={16} className="flex-none text-text-muted" />
                  </button>
                </Field>
                <Field label="Status" span>
                  <button type="button" className={cell} aria-label={`Status: ${STATUS_LABELS[status]}`} aria-haspopup="dialog" onClick={() => setPicker({ kind: "status" })}>
                    <span className="min-w-0 flex-1 truncate">{STATUS_LABELS[status]}</span>
                    <ChevronDown size={16} className="flex-none text-text-muted" />
                  </button>
                </Field>
                <div className="col-span-2">
                  <span className="mb-1 block font-mono text-xs uppercase tracking-[0.06em] text-text-muted">Priority</span>
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Priority">
                    {PRIORITIES.map((p) => (
                      <TogglePill key={p} on={priority === p} onClick={() => setPriority(p)}>
                        {PRIORITY_LABELS[p]}
                      </TogglePill>
                    ))}
                  </div>
                </div>
                <Field label="Start date" htmlFor="new-start">
                  <input id="new-start" type="date" value={dates.start} aria-invalid={startAfterDue} onChange={(e) => setDates({ ...dates, start: e.target.value })} className={`${cell} !px-2 font-mono ${startAfterDue ? "!border-danger" : ""}`} />
                </Field>
                <Field label="Due date" htmlFor="new-due">
                  <input id="new-due" type="date" value={dates.due} aria-invalid={startAfterDue} onChange={(e) => setDates({ ...dates, due: e.target.value })} className={`${cell} !px-2 font-mono ${startAfterDue ? "!border-danger" : ""}`} />
                </Field>
                {startAfterDue && (
                  <p role="alert" className="col-span-2 -mt-1 font-mono text-xs text-danger" data-testid="date-note">
                    Start date is after the due date.
                  </p>
                )}
                <div className="col-span-2">
                  <span className="mb-1 block font-mono text-xs uppercase tracking-[0.06em] text-text-muted">Tags</span>
                  <div className="flex flex-wrap items-center gap-2" data-testid="new-tags">
                    {tags.map((t) => (
                      <span key={t} className="inline-flex h-7 items-center rounded-full border border-border-light pl-3 font-mono text-xs text-text-secondary">
                        #{t}
                        <button type="button" aria-label={`Remove tag ${t}`} onClick={() => setTags((l) => l.filter((x) => x !== t))} className="flex h-7 w-7 items-center justify-center text-text-muted">
                          <Close size={13} />
                        </button>
                      </span>
                    ))}
                    {tagInput === null ? (
                      <button type="button" onClick={() => setTagInput("")} className="flex h-7 items-center gap-1 rounded-full px-2 font-mono text-xs text-accent">
                        <Plus size={14} /> Tag
                      </button>
                    ) : (
                      <input
                        autoFocus
                        aria-label="New tag"
                        value={tagInput}
                        placeholder="tag"
                        enterKeyHint="done"
                        autoCapitalize="none"
                        onChange={(e) => setTagInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === ",") {
                            e.preventDefault();
                            addTag(tagInput);
                          } else if (e.key === "Escape") setTagInput(null);
                        }}
                        onBlur={() => setTimeout(() => setTagInput((cur) => (cur !== null && cleanTag(cur) ? (addTag(cur), null) : null)), 120)}
                        className="h-8 w-32 rounded-lg border border-border-light bg-surface-panel px-2.5 font-mono !leading-5 text-text-primary"
                      />
                    )}
                  </div>
                  {tagInput !== null && tagSuggestions.length > 0 && (
                    <div className="no-scrollbar -mx-3 mt-1 flex gap-2 overflow-x-auto px-3" role="listbox" aria-label="Tag suggestions">
                      {tagSuggestions.map((t) => (
                        <button key={t} type="button" role="option" aria-selected={false} onPointerDown={(e) => e.preventDefault()} onClick={() => addTag(t)} className="flex h-7 flex-none items-center rounded-full border border-border-light bg-surface-raised px-3 font-mono text-xs text-text-secondary">
                          #{t}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="col-span-2">
                  <SwitchRow label="Milestone" checked={milestone} onChange={setMilestone} />
                </div>
                <div className="col-span-2">
                  <span className="mb-1 block font-mono text-xs uppercase tracking-[0.06em] text-text-muted">Linked note</span>
                  {notePath ? (
                    <div className="flex items-center gap-2">
                      <span className="flex h-12 min-w-0 flex-1 items-center gap-2 rounded-xl border border-border-light bg-surface-panel px-3" title={notePath}>
                        <Doc size={18} className="flex-none text-text-muted" />
                        <span className="min-w-0 flex-1 truncate font-mono text-xs text-text-primary">{notePath}</span>
                      </span>
                      <button type="button" onClick={() => setNotePath(null)} className="h-11 flex-none px-3 text-sm font-medium text-text-secondary">
                        Unlink
                      </button>
                    </div>
                  ) : (
                    <button type="button" onClick={() => setPicker({ kind: "note" })} className="flex h-11 items-center gap-2 text-[16px] font-medium text-accent">
                      <Plus size={16} /> Link note
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </Sheet>

      {picker?.kind === "assignees" && (
        <OptionSheet
          title="Assignees"
          kind="Task"
          mode="multi"
          searchable
          searchLabel="Search people"
          allowCustom="Search or type a name…"
          options={people.map((p) => ({ value: p.name, label: p.name, sub: p.is_me ? "you" : (p.company ?? undefined) }))}
          selected={assignees}
          onApply={setAssignees}
          onClose={() => setPicker(null)}
        />
      )}
      {picker?.kind === "project" && (
        <OptionSheet
          title="Project"
          kind="Task"
          mode="single"
          searchable
          searchLabel="Search projects"
          clearLabel="No project"
          options={projects.map((p) => ({ value: String(p.id), label: p.code, sub: p.name, swatch: p.color ?? undefined }))}
          selected={projectId !== null ? [String(projectId)] : []}
          onPick={(v) => setProjectId(v === null ? null : Number(v))}
          onClose={() => setPicker(null)}
        />
      )}
      {picker?.kind === "status" && (
        <OptionSheet
          title="Status"
          kind="Task"
          mode="single"
          options={creatable.map((s) => ({ value: s, label: STATUS_LABELS[s] }))}
          selected={[status]}
          onPick={(v) => v && setStatus(v as TaskStatus)}
          onClose={() => setPicker(null)}
        />
      )}
      {picker?.kind === "note" && <NotePickerSheet onPick={setNotePath} onClose={() => setPicker(null)} />}
      {picker?.kind === "field" && (
        <OptionSheet
          title={picker.field.name}
          kind="Field"
          mode="single"
          searchable={picker.field.type === "person"}
          clearLabel="None"
          options={picker.field.type === "person" ? people.map((p) => ({ value: p.name, label: p.name })) : (picker.field.options ?? []).map((o) => ({ value: o, label: o, swatch: picker.field.colors?.[o] }))}
          selected={fields[picker.field.id] !== undefined ? [String(fields[picker.field.id])] : []}
          onPick={(v) => setField(picker.field, v)}
          onClose={() => setPicker(null)}
        />
      )}
    </>
  );
}
