import { useEffect, useMemo, useState, type ReactNode } from "react";

import Sheet, { SheetHeader } from "../components/Sheet";
import { Check } from "../components/icons";
import { Button } from "../components/ui";
import { usePeople } from "../lib/people";
import { useSpace } from "../lib/space";
import { fetchTags, fetchTasks, matchesKeywords, PRIORITIES, SORT_LABELS, STATUSES, type SortKey, type SortSpec } from "../lib/tasksApi";
import { PRIORITY_LABELS, STATUS_LABELS, statusColor, type CustomFieldDef, type Person, type TaskPriority, type TaskStatus } from "../lib/types";
import { NO_FILTERS, taskQuery, type ViewFilters } from "../lib/views";
import { FieldLabel, SwitchRow, TogglePill, TriState } from "./bits";
import { OptionSheet } from "./Pickers";

export function ProjectFilterSheet({ selected, onApply, onClose }: { selected: number[]; onApply: (ids: number[]) => void; onClose: () => void }) {
  const { projects } = useSpace();
  return (
    <OptionSheet
      title="Project"
      kind="Filter"
      mode="multi"
      searchable
      searchLabel="Search projects"
      options={projects.map((p) => ({ value: String(p.id), label: p.code, sub: p.name, swatch: p.color ?? undefined }))}
      selected={selected.map(String)}
      onApply={(v) => onApply(v.map(Number))}
      onClose={onClose}
      empty="No projects in this space."
    />
  );
}

/** "" is the unassigned option, as in the API (`assignee=` asks for unassigned tasks). */
export const UNASSIGNED = "";
export function AssigneeFilterSheet({ selected, onApply, onClose }: { selected: string[]; onApply: (names: string[]) => void; onClose: () => void }) {
  const { spaceId } = useSpace();
  const { people } = usePeople(spaceId);
  return (
    <OptionSheet
      title="Assignee"
      kind="Filter"
      mode="multi"
      searchable
      searchLabel="Search people"
      options={[{ value: UNASSIGNED, label: "Unassigned" }, ...people.map((p) => ({ value: p.name, label: p.name, sub: p.is_me ? "you" : (p.company ?? undefined) }))]}
      selected={selected}
      onApply={onApply}
      onClose={onClose}
    />
  );
}

export function SortSheet({ sort, onChange, onClose }: { sort: SortSpec; onChange: (s: SortSpec) => void; onClose: () => void }) {
  return (
    <Sheet label="Sort" onClose={onClose} header={<SheetHeader title="Sort by" kind="List order" />}>
      <div className="border-t border-border">
        <div role="radiogroup" aria-label="Sort by">
          {(Object.keys(SORT_LABELS) as SortKey[]).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={sort.key === k} onClick={() => onChange({ ...sort, key: k })} className={`flex h-[52px] w-full items-center gap-3 px-4 text-left text-[16px] active:bg-surface-active ${sort.key === k ? "text-accent" : "text-text-primary"}`}>
              <span className="flex-1">{SORT_LABELS[k]}</span>
              {k === "due" && <span className="font-mono text-xs text-text-muted">none last</span>}
              {sort.key === k && <Check size={18} />}
            </button>
          ))}
        </div>
        <div className="px-4 pb-3 pt-2">
          <div role="radiogroup" aria-label="Direction" className="flex overflow-hidden rounded-xl border border-border-light">
            {(["asc", "desc"] as const).map((d) => (
              <button key={d} type="button" role="radio" aria-checked={sort.dir === d} onClick={() => onChange({ ...sort, dir: d })} className={`h-11 flex-1 text-sm font-medium ${sort.dir === d ? "bg-accent/15 text-accent" : "text-text-secondary"}`}>
                {d === "asc" ? "Ascending" : "Descending"}
              </button>
            ))}
          </div>
          <p className="mt-2 text-sm text-text-muted">Sorting is kept on this phone; it isn't part of a saved view.</p>
        </div>
      </div>
    </Sheet>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="border-t border-border px-4 py-3" aria-label={title}>
    <h3 className="mb-2 font-mono text-xs uppercase tracking-[0.08em] text-text-muted">{title}</h3>
    {children}
  </section>
);

const inputCls = "h-12 w-full min-w-0 rounded-xl border border-border-light bg-surface-panel px-3 text-text-primary";

/** The full-height `+ Filters` sheet: edits a draft, with a live result count on Apply. No Gantt controls, by design. */
export function FiltersSheet({
  filters,
  archived,
  onApply,
  onClose,
}: {
  filters: ViewFilters;
  archived: boolean;
  onApply: (f: ViewFilters, archived: boolean) => void;
  onClose: () => void;
}) {
  const { space, spaceId } = useSpace();
  const { people } = usePeople(spaceId);
  const [draft, setDraft] = useState(filters);
  const [showArchived, setShowArchived] = useState(archived);
  const [tags, setTags] = useState<string[]>([]);
  const [tagText, setTagText] = useState(filters.tag ?? "");
  const [count, setCount] = useState<number | null>(null);
  const fields = space?.custom_fields_schema ?? [];
  const set = <K extends keyof ViewFilters>(k: K, v: ViewFilters[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const toggleIn = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  useEffect(() => {
    void fetchTags(spaceId).then(setTags);
  }, [spaceId]);

  // "Apply (N results)": the count the draft would give, a moment after the last change.
  const query = useMemo(() => taskQuery(spaceId, draft, showArchived), [spaceId, draft, showArchived]);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      fetchTasks(query)
        .then((list) => live && setCount(list.length))
        .catch(() => live && setCount(null));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  const tagSuggestions = tagText.trim() && tagText.trim().toLowerCase() !== draft.tag ? tags.filter((t) => t.toLowerCase().includes(tagText.trim().toLowerCase().replace(/^#/, ""))).slice(0, 8) : [];
  const setCf = (id: string, value: string | null) =>
    setDraft((d) => {
      const next = { ...d.custom_fields };
      if (value === null) delete next[id];
      else next[id] = value;
      return { ...d, custom_fields: next };
    });

  const reset = () => {
    // The Gantt settings are not this sheet's to change.
    setDraft({ ...NO_FILTERS, is_gantt_task: filters.is_gantt_task, gantt_color_by: filters.gantt_color_by });
    setTagText("");
    setShowArchived(false);
  };

  return (
    <Sheet
      full
      label="Filters"
      onClose={onClose}
      header={<SheetHeader title="Filters" kind="Tasks" />}
      footer={
        <div className="flex gap-3 pb-1">
          <Button tone="secondary" className="flex-1" onClick={reset}>
            Reset
          </Button>
          <Button
            className="flex-[2]"
            onClick={() => {
              const tag = tagText.trim().replace(/^#/, "").toLowerCase();
              onApply({ ...draft, tag: tag || null }, showArchived);
              onClose();
            }}
          >
            Apply{count !== null ? ` (${count} ${count === 1 ? "result" : "results"})` : ""}
          </Button>
        </div>
      }
    >
      <Section title="Priority">
        <div className="flex flex-wrap gap-2">
          {PRIORITIES.map((p: TaskPriority) => (
            <TogglePill key={p} on={draft.priority.includes(p)} onClick={() => set("priority", toggleIn(draft.priority, p))}>
              {PRIORITY_LABELS[p]}
            </TogglePill>
          ))}
        </div>
      </Section>
      <Section title="Status">
        <div className="flex flex-wrap gap-2">
          {STATUSES.filter((s) => s !== "archived").map((s: TaskStatus) => (
            <TogglePill key={s} on={draft.status.includes(s)} color={statusColor(space?.status_colors, s)} onClick={() => set("status", toggleIn(draft.status, s))}>
              {STATUS_LABELS[s]}
            </TogglePill>
          ))}
        </div>
      </Section>
      <Section title="Assignees">
        <AssigneePills selected={draft.assignee} people={people} onChange={(v) => set("assignee", v)} />
      </Section>
      <Section title="Tag">
        <label htmlFor="f-tag" className="sr-only">
          Tag
        </label>
        <input id="f-tag" value={tagText} placeholder="any tag" autoCapitalize="none" autoCorrect="off" enterKeyHint="done" onChange={(e) => setTagText(e.target.value)} className={`${inputCls} font-mono`} />
        {tagSuggestions.length > 0 && (
          <div className="no-scrollbar -mx-4 mt-2 flex gap-2 overflow-x-auto px-4" role="listbox" aria-label="Tag suggestions">
            {tagSuggestions.map((t) => (
              <button key={t} type="button" role="option" aria-selected={false} onClick={() => setTagText(t)} className="flex h-11 flex-none items-center rounded-full border border-border-light bg-surface-panel px-3 font-mono text-xs text-text-secondary">
                #{t}
              </button>
            ))}
          </div>
        )}
      </Section>
      <Section title="Dates">
        <TriState label="Has a due date" value={draft.has_deadline} onChange={(v) => set("has_deadline", v)} />
        <TriState label="Has a start date" value={draft.has_start_date} onChange={(v) => set("has_start_date", v)} />
        <div className="mt-2 grid grid-cols-2 gap-3">
          {(
            [
              ["due_after", "Due after"],
              ["due_before", "Due before"],
              ["start_after", "Start after"],
              ["start_before", "Start before"],
            ] as const
          ).map(([k, label]) => (
            <div key={k} className="min-w-0">
              <FieldLabel htmlFor={`f-${k}`}>{label}</FieldLabel>
              <input id={`f-${k}`} type="date" value={draft[k] ?? ""} onChange={(e) => set(k, e.target.value || null)} className={`${inputCls} font-mono`} />
            </div>
          ))}
        </div>
      </Section>
      <Section title="Flags">
        <TriState label="Milestone" value={draft.is_milestone} onChange={(v) => set("is_milestone", v)} />
        <TriState label="Linked to a note" value={draft.has_note} onChange={(v) => set("has_note", v)} />
      </Section>
      {fields.length > 0 && (
        <Section title="Space fields">
          <div className="flex flex-col gap-4">
            {fields.map((f) => (
              <CustomFieldFilter key={f.id} field={f} value={draft.custom_fields[f.id]} people={people.map((p) => p.name)} onChange={(v) => setCf(f.id, v)} />
            ))}
          </div>
        </Section>
      )}
      <Section title="Archive">
        <SwitchRow label="Show archived" checked={showArchived} onChange={setShowArchived} />
      </Section>
    </Sheet>
  );
}

/** Unassigned, everyone in the People directory (with a filter box when the roster is long), and any other name already in the filter. */
function AssigneePills({ selected, people, onChange }: { selected: string[]; people: Person[]; onChange: (v: string[]) => void }) {
  const [q, setQ] = useState("");
  const names = people.map((p) => p.name);
  const extra = selected.filter((n) => n !== UNASSIGNED && !names.includes(n));
  const all = [
    ...people.map((p) => ({ value: p.name, label: p.name, hint: p.is_me ? "you" : null })),
    ...extra.map((n) => ({ value: n, label: n, hint: null })),
  ];
  const shown = all.filter((o) => matchesKeywords(o.label, q));
  const toggle = (v: string) => onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  return (
    <div>
      {people.length > 8 && (
        <input type="search" aria-label="Filter people" placeholder="Filter people…" value={q} onChange={(e) => setQ(e.target.value)} className={`${inputCls} mb-2`} />
      )}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Assignees">
        {!q.trim() && (
          <TogglePill on={selected.includes(UNASSIGNED)} onClick={() => toggle(UNASSIGNED)}>
            Unassigned
          </TogglePill>
        )}
        {shown.map((o) => (
          <TogglePill key={o.value} on={selected.includes(o.value)} onClick={() => toggle(o.value)}>
            {o.label}
            {o.hint && <span className="font-mono text-xs opacity-70">{o.hint}</span>}
          </TogglePill>
        ))}
        {q.trim() && !shown.length && <p className="text-sm text-text-muted">No one matches.</p>}
      </div>
    </div>
  );
}

function CustomFieldFilter({ field, value, people, onChange }: { field: CustomFieldDef; value: string | undefined; people: string[]; onChange: (v: string | null) => void }) {
  const id = `cf-${field.id}`;
  if (field.type === "dropdown")
    return (
      <div role="group" aria-label={field.name}>
        <FieldLabel>{field.name}</FieldLabel>
        <div className="flex flex-wrap gap-2">
          {(field.options ?? []).map((o) => (
            <TogglePill key={o} on={value === o} color={field.colors?.[o]} onClick={() => onChange(value === o ? null : o)}>
              {o}
            </TogglePill>
          ))}
        </div>
      </div>
    );
  if (field.type === "checkbox") return <TriState label={field.name} value={value === undefined ? null : value === "true"} onChange={(v) => onChange(v === null ? null : String(v))} />;
  if (field.type === "person")
    return (
      <div>
        <FieldLabel htmlFor={id}>{field.name}</FieldLabel>
        <select id={id} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} className={inputCls}>
          <option value="">Any</option>
          {people.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>
    );
  return (
    <div>
      <FieldLabel htmlFor={id}>{field.name}</FieldLabel>
      <input id={id} type={field.type === "number" ? "text" : field.type === "date" ? "date" : "text"} inputMode={field.type === "number" ? "decimal" : undefined} value={value ?? ""} onChange={(e) => onChange(e.target.value.trim() ? e.target.value : null)} placeholder="any" className={inputCls} />
    </div>
  );
}
