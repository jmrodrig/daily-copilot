import { useEffect, useState } from "react";

import { getJson, message } from "../lib/api";
import { useSpace } from "../lib/space";
import { fetchTasks } from "../lib/tasksApi";
import { STATUS_LABELS, type NoteRecent, type TaskItem } from "../lib/types";
import { taskQuery, NO_FILTERS } from "../lib/views";
import { OptionSheet } from "./Pickers";

/** Picks one of the space's open tasks (a dependency, a task to link to a note, a task to reference). */
export function TaskPickerSheet({
  title,
  exclude = [],
  onPick,
  onClose,
  onCreate,
}: {
  title: string;
  exclude?: number[];
  onPick: (task: TaskItem) => void;
  onClose: () => void;
  /** Offers `Create "<typed>"`; the picked value is then a new task's title. */
  onCreate?: (title: string) => void;
}) {
  const { spaceId } = useSpace();
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetchTasks(taskQuery(spaceId, NO_FILTERS))
      .then((list) => live && setTasks(list))
      .catch((err) => live && setError(message(err)));
    return () => {
      live = false;
    };
  }, [spaceId]);
  const list = (tasks ?? []).filter((t) => !exclude.includes(t.id));
  return (
    <OptionSheet
      title={title}
      kind="Task"
      mode="single"
      searchable
      searchLabel="Find a task"
      allowCustom={onCreate ? "Find a task, or type a new title…" : undefined}
      options={list.map((t) => ({ value: String(t.id), label: t.title, sub: `#${t.id}${t.project_code ? ` · ${t.project_code}` : ""}`, badge: STATUS_LABELS[t.status], keywords: `${t.id} ${t.project_code ?? ""} ${t.tags.join(" ")} ${t.assignees.join(" ")}` }))}
      selected={[]}
      onPick={(v) => {
        const t = list.find((x) => String(x.id) === v);
        if (t) onPick(t);
      }}
      onClose={onClose}
      empty={error ? `Couldn't load tasks: ${error}` : tasks ? "No tasks to pick." : "Loading tasks…"}
      onCreateText={onCreate}
    />
  );
}

/** Picks a note of the space (most recently edited first). */
export function NotePickerSheet({ title = "Link a note", onPick, onClose }: { title?: string; onPick: (path: string) => void; onClose: () => void }) {
  const { spaceId } = useSpace();
  const [notes, setNotes] = useState<NoteRecent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    getJson<NoteRecent[]>(`/api/notes/recent?space_id=${spaceId}`)
      .then((list) => live && setNotes(list))
      .catch((err) => live && setError(message(err)));
    return () => {
      live = false;
    };
  }, [spaceId]);
  return (
    <OptionSheet
      title={title}
      kind="Note"
      mode="single"
      searchable
      searchLabel="Find a note"
      options={(notes ?? []).map((n) => ({ value: n.path, label: n.title, sub: n.path }))}
      selected={[]}
      onPick={(v) => v && onPick(v)}
      onClose={onClose}
      empty={error ? `Couldn't load notes: ${error}` : notes ? "No notes match." : "Loading notes…"}
    />
  );
}
