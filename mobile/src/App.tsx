import { useCallback, useRef, useState } from "react";

import { BottomNav, ConnectionBanner, Placeholder, TopBar, type Tab } from "./components/Shell";
import { useLayerHistory, useVisualViewportHeight } from "./lib/platform";
import NoteScreen, { type NoteEntry, type NoteReturn } from "./notes/NoteScreen";
import NotesBrowser, { type NotesBrowserHandle } from "./notes/NotesBrowser";
import { useSpace } from "./lib/space";
import TasksTab from "./tasks/TasksTab";

let entryId = 0;

/** The companion: Notes (browser, viewer, editor) and Tasks (list, board, task sheet), with an honest placeholder for Co-Pilot. */
export default function App() {
  const [tab, setTab] = useState<Tab>("notes");
  const [stack, setStack] = useState<NoteEntry[]>([]);
  const [version, setVersion] = useState(0);
  // Set when Back from a note opened from a task sheet returns to Tasks: that sheet opens again.
  const [reopen, setReopen] = useState<{ taskId: number; n: number } | null>(null);
  const browser = useRef<NotesBrowserHandle>(null);
  const vvh = useVisualViewportHeight();
  const { spaceId } = useSpace();

  // Tasks and Co-Pilot sit one step off Notes: Back returns to Notes rather than leaving the app.
  useLayerHistory(tab !== "notes", () => setTab("notes"));

  const openNote = useCallback((path: string, edit: boolean, focusBody = false, returnTo?: NoteReturn) => {
    setTab("notes");
    setStack((s) => [...s, { id: ++entryId, path, edit, focusBody, returnTo }]);
  }, []);
  const stackRef = useRef(stack);
  stackRef.current = stack;
  const closeTop = useCallback(() => {
    const top = stackRef.current[stackRef.current.length - 1];
    setStack((s) => s.slice(0, -1));
    setVersion((v) => v + 1);
    // A note opened from a task goes back to that task, on the Tasks tab.
    if (top?.returnTo) {
      setTab(top.returnTo.tab);
      setReopen({ taskId: top.returnTo.taskId, n: Date.now() });
    }
  }, []);

  // A different space has different notes: close what was open.
  const lastSpace = useRef(spaceId);
  if (lastSpace.current !== spaceId) {
    lastSpace.current = spaceId;
    if (stack.length) setStack([]);
    if (reopen) setReopen(null);
  }

  const top = stack[stack.length - 1];
  const editing = !!top?.edit;

  const onTab = (next: Tab) => {
    if (next === tab) {
      if (next === "notes") {
        if (stack.length) setStack([]);
        browser.current?.scrollToTop();
      }
      return;
    }
    setTab(next);
  };

  return (
    <div className="flex flex-col overflow-hidden" style={{ height: vvh, background: "#0F171C", paddingTop: "var(--sat)", paddingLeft: "var(--sal)", paddingRight: "var(--sar)" }}>
      {!top && <TopBar />}
      <ConnectionBanner />
      <main className="relative flex min-h-0 flex-1 flex-col bg-background">
        <NotesBrowser ref={browser} version={version} hidden={tab !== "notes"} inert={stack.length > 0} onOpenNote={openNote} />
        <TasksTab hidden={tab !== "tasks"} reopen={reopen} onOpenNote={(path, returnTo) => openNote(path, false, false, returnTo)} />
        <Placeholder hidden={tab !== "copilot"} eyebrow="ASSISTANT" title="Co-Pilot" icon="chat" text="Co-Pilot chat isn't in the mobile app yet. Use the desktop for now." />
        {stack.map((entry, i) => (
          <NoteScreen
            key={entry.id}
            entry={entry}
            active={i === stack.length - 1}
            onClose={closeTop}
            onSetEdit={(edit, focusBody = false) => setStack((s) => s.map((e) => (e.id === entry.id ? { ...e, edit, focusBody } : e)))}
            onOpenNote={(path) => openNote(path, false)}
            onPath={(path) => setStack((s) => s.map((e) => (e.id === entry.id ? { ...e, path } : e)))}
            onChanged={() => setVersion((v) => v + 1)}
          />
        ))}
      </main>
      {!editing && <BottomNav tab={tab} onTab={onTab} />}
    </div>
  );
}
