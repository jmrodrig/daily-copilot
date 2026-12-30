import type { ReactNode } from "react";

import { ChevronDown } from "../components/icons";
import { ProjectDot, projectColor, tint } from "../components/ui";
import { isOverdue } from "../lib/tasksApi";
import { initials } from "../lib/people";
import { useSpace } from "../lib/space";
import { STATUS_LABELS, statusColor, type CustomFieldDef, type CustomFieldValue, type Person, type TaskItem, type TaskStatus } from "../lib/types";

/** `due 2026-12-01`-style date, mono, amber and prefixed "overdue" when late (never colour alone). */
export function DueDate({ task }: { task: Pick<TaskItem, "deadline" | "status"> }) {
  if (!task.deadline) return null;
  const overdue = isOverdue(task);
  return (
    <span className={`flex-none font-mono text-xs ${overdue ? "text-accent" : "text-text-muted"}`} title={overdue ? "Overdue" : "Due"}>
      {overdue ? "overdue " : ""}
      {task.deadline}
    </span>
  );
}

export function StatusChip({ task, status }: { task?: Pick<TaskItem, "status">; status?: TaskStatus }) {
  const { space } = useSpace();
  const s = (status ?? task?.status) as TaskStatus;
  const color = statusColor(space?.status_colors, s);
  return (
    <span className="inline-flex h-[22px] flex-none items-center gap-1.5 whitespace-nowrap rounded-full border px-2 font-mono text-xs uppercase" style={{ color, borderColor: color, background: tint(color, 0.12) }}>
      {STATUS_LABELS[s]}
    </span>
  );
}

/** Project dot + code. */
export function ProjectTag({ task }: { task: Pick<TaskItem, "project_code" | "project_color"> }) {
  const { projects } = useSpace();
  if (!task.project_code) return null;
  return (
    <span className="inline-flex min-w-0 flex-none items-center gap-1.5 font-mono text-xs text-text-secondary">
      <ProjectDot color={task.project_color ?? projectColor(task.project_code, projects)} />
      <span className="max-w-[120px] truncate">{task.project_code}</span>
    </span>
  );
}

/** A 24px initials avatar in the person's colour. */
export function Avatar({ name, person, size = 24, ring = false }: { name: string; person?: Person; size?: number; ring?: boolean }) {
  const color = person?.color ?? "#6CB6EA";
  return (
    <span
      className={`flex flex-none items-center justify-center rounded-full border font-mono font-medium ${ring ? "border-surface-raised" : "border-transparent"}`}
      style={{ width: size, height: size, fontSize: 12, lineHeight: 1, background: `linear-gradient(${tint(color, 0.3)}, ${tint(color, 0.3)}), #1A252D`, color: "#E8EEF1" }}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}

/** Up to `max` overlapped avatars then a `+N` chip; the accessible name lists everyone. */
export function AvatarCluster({ names, people = [], max = 3 }: { names: string[]; people?: Person[]; max?: number }) {
  if (!names.length) return null;
  const shown = names.slice(0, max);
  const more = names.length - shown.length;
  return (
    <span className="flex flex-none items-center" role="img" aria-label={`Assigned to ${names.join(", ")}`} data-testid="avatars">
      {shown.map((n, i) => (
        <span key={n} style={{ marginLeft: i ? -8 : 0 }} className="flex">
          <Avatar name={n} person={people.find((p) => p.name === n)} ring />
        </span>
      ))}
      {more > 0 && (
        <span className="-ml-2 flex h-6 min-w-6 items-center justify-center rounded-full border border-surface-raised bg-surface-active px-1 font-mono text-xs text-text-secondary" aria-hidden="true">
          +{more}
        </span>
      )}
    </span>
  );
}

/** A mono pill. */
export function MiniPill({ children, color, bar = false, title }: { children: ReactNode; color?: string; bar?: boolean; title?: string }) {
  return (
    <span
      title={title}
      className="inline-flex h-[22px] min-w-0 flex-none items-center overflow-hidden rounded-md border border-border-light bg-surface-panel px-2 font-mono text-xs text-text-secondary"
      style={bar && color ? { boxShadow: `inset 3px 0 0 ${color}`, paddingLeft: 10 } : undefined}
    >
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A 44px-tall toggle pill (filters, priority, status). */
export function TogglePill({ on, onClick, children, color }: { on: boolean; onClick: () => void; children: ReactNode; color?: string }) {
  const c = color ?? "#F2B544";
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`flex h-11 flex-none items-center gap-2 rounded-full border px-4 text-sm font-medium ${on ? "text-text-primary" : "border-border-light text-text-secondary"}`}
      style={on ? { borderColor: c, background: tint(c, 0.16), color: c } : undefined}
    >
      {children}
    </button>
  );
}

/** Any / Yes / No. */
export function TriState({ label, value, onChange }: { label: string; value: boolean | null; onChange: (v: boolean | null) => void }) {
  const opts: [string, boolean | null][] = [
    ["Any", null],
    ["Yes", true],
    ["No", false],
  ];
  return (
    <div className="flex min-h-11 items-center gap-3 py-1">
      <span className="min-w-0 flex-1 text-[16px] text-text-primary">{label}</span>
      <div role="radiogroup" aria-label={label} className="flex flex-none overflow-hidden rounded-xl border border-border-light">
        {opts.map(([t, v]) => (
          <button key={t} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)} className={`h-11 w-14 text-sm font-medium ${value === v ? "bg-accent/15 text-accent" : "text-text-secondary"}`}>
            {t}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A 44px switch row. */
export function SwitchRow({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className="flex min-h-11 w-full items-center gap-3 disabled:opacity-50">
      <span className="min-w-0 flex-1 text-left text-[16px] text-text-primary">{label}</span>
      <span className={`relative h-7 w-12 flex-none rounded-full border transition-colors ${checked ? "border-accent bg-accent/30" : "border-border-light bg-surface-panel"}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full transition-all ${checked ? "left-[22px] bg-accent" : "left-0.5 bg-text-muted"}`} />
      </span>
    </button>
  );
}

/** The mono caption above a field. */
export const FieldLabel = ({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) => (
  <label htmlFor={htmlFor} className="mb-0.5 block font-mono text-xs uppercase tracking-[0.06em] text-text-muted">
    {children}
  </label>
);

// ---- Field cells shared by the task sheet and the new-task sheet ----------------------------------------------------------------
export const cell = "flex h-9 w-full min-w-0 items-center gap-2 rounded-lg border border-border-light bg-surface-panel px-2.5 text-left text-sm text-text-primary disabled:opacity-60";

export function Field({ label, span = false, children, htmlFor }: { label: string; span?: boolean; children: ReactNode; htmlFor?: string }) {
  return (
    <div className={`min-w-0 ${span ? "col-span-2" : "max-[360px]:col-span-2"}`}>
      <FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>
      {children}
    </div>
  );
}


/** One of the space's custom fields as an editable cell: a picker button, a switch, or an input. */
export function CustomField({ field, value, onSet, onFlush, onPick, fullSpan = false }: { fullSpan?: boolean; field: CustomFieldDef; value: CustomFieldValue | undefined; onSet: (v: CustomFieldValue | null, now: boolean) => void; onFlush?: () => void; onPick: () => void }) {
  const id = `cf-${field.id}`;
  if (field.type === "dropdown" || field.type === "person") {
    const color = field.type === "dropdown" && value !== undefined ? field.colors?.[String(value)] : undefined;
    return (
      <Field label={field.name} span={fullSpan || field.type === "person"}>
        <button type="button" className={cell} aria-label={`${field.name}: ${value ?? "none"}`} aria-haspopup="dialog" onClick={onPick} style={color ? { boxShadow: `inset 3px 0 0 ${color}`, background: tint(color, 0.1) } : undefined}>
          <span className={`min-w-0 flex-1 truncate ${value === undefined ? "text-text-muted" : ""}`}>{value === undefined ? "None" : String(value)}</span>
          <ChevronDown size={16} className="flex-none text-text-muted" />
        </button>
      </Field>
    );
  }
  if (field.type === "checkbox")
    return (
      <div className="col-span-2">
        <button type="button" role="switch" aria-checked={value === true} aria-label={field.name} onClick={() => onSet(value === true ? null : true, true)} className="flex min-h-11 w-full items-center gap-3">
          <span className="min-w-0 flex-1 text-left text-[16px] text-text-primary">{field.name}</span>
          <span className={`relative h-7 w-12 flex-none rounded-full border ${value === true ? "border-accent bg-accent/30" : "border-border-light bg-surface-panel"}`}>
            <span className={`absolute top-0.5 h-5 w-5 rounded-full transition-all ${value === true ? "left-[22px] bg-accent" : "left-0.5 bg-text-muted"}`} />
          </span>
        </button>
      </div>
    );
  if (field.type === "number" || field.type === "text" || field.type === "date")
    return (
      <Field label={field.name} htmlFor={id} span={fullSpan || field.type === "text"}>
        <input
          id={id}
          type={field.type === "date" ? "date" : "text"}
          inputMode={field.type === "number" ? "decimal" : undefined}
          value={value === undefined ? "" : String(value)}
          onChange={(e) => {
            const raw = e.target.value;
            if (raw === "") return onSet(null, field.type === "date");
            if (field.type === "number") return onSet(Number.isNaN(Number(raw)) ? raw : Number(raw), false);
            onSet(raw, field.type === "date");
          }}
          onBlur={onFlush}
          className={`${cell} !leading-5 ${field.type !== "text" ? "font-mono" : ""}`}
        />
      </Field>
    );
  // A field type this version doesn't know: shown, never edited.
  return (
    <Field label={field.name} span>
      <div className={`${cell} text-text-muted`}>{value === undefined ? "—" : String(value)}</div>
    </Field>
  );
}


/**
 * Which custom fields should span the full row. Half-width fields (dropdown, number, date) pair up two to a row; one left
 * alone at the start of a row (the last field, or followed by a full-width one) takes the whole row instead.
 */
export function spanCustomFields(schema: CustomFieldDef[]): boolean[] {
  const half = (f: CustomFieldDef | undefined) => !!f && (f.type === "dropdown" || f.type === "number" || f.type === "date");
  const out: boolean[] = [];
  let col = 0;
  schema.forEach((f, i) => {
    if (!half(f)) {
      out.push(false);
      col = 0;
      return;
    }
    if (col === 0 && !half(schema[i + 1])) {
      out.push(true);
      return;
    }
    out.push(false);
    col = col === 0 ? 1 : 0;
  });
  return out;
}
