import { useToast } from "../components/ui";
import { usePeople } from "../lib/people";
import { useSpace } from "../lib/space";
import { createTask } from "../lib/tasksApi";
import type { TaskItem } from "../lib/types";
import { NO_FILTERS } from "../lib/views";
import CreateTaskSheet from "../tasks/CreateTaskSheet";

/** The project whose folder holds the note, if any. */
export const projectForNote = (projects: { id: number; folder_path: string | null }[], notePath: string) =>
  projects.find((p) => p.folder_path && notePath.startsWith(`${p.folder_path.replace(/\/+$/, "")}/`))?.id ?? null;

/** The task sheet opened from a note: linked to the note (and its folder's project), with an optional title already typed. */
export default function NoteTaskCreate({ notePath, initialTitle = "", onCreated, onClose }: { notePath: string; initialTitle?: string; onCreated: (task: TaskItem) => void; onClose: () => void }) {
  const { spaceId, projects } = useSpace();
  const { people, me } = usePeople(spaceId);
  const toast = useToast();
  return (
    <CreateTaskSheet
      filters={NO_FILTERS}
      lockedStatus={null}
      people={people}
      me={me}
      initialTitle={initialTitle}
      initialNotePath={notePath}
      initialProjectId={projectForNote(projects, notePath)}
      onCreate={async (body) => {
        const created = await createTask({ ...body, space_id: spaceId });
        toast(`Created “${created.title}”`);
        onCreated(created);
      }}
      onClose={onClose}
    />
  );
}
