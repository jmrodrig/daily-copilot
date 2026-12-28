import { useCallback, useRef, useState } from "react";

import { BottomNav, ConnectionBanner, Placeholder, TopBar, type Tab } from "./components/Shell";
import { useLayerHistory, useVisualViewportHeight } from "./lib/platform";
import NoteScreen, { type NoteEntry } from "./notes/NoteScreen";
import NotesBrowser, { type NotesBrowserHandle } from "./notes/NotesBrowser";
import { useSpace } from "./lib/space";

let entryId = 0;

/** The companion: Notes (browser, viewer, editor), with honest placeholders for Tasks and Co-Pilot. */
export default function App() {
  const [tab, setTab] = useState<Tab>("notes");
  const [stack, setStack] = useState<NoteEntry[]>([]);
  const [version, setVersion] = useState(0);
  const browser = useRef<NotesBrowserHandle>(null);
  const vvh = useVisualViewportHeight();
  const { spaceId } = useSpace();

  // Tasks and Co-Pilot sit one step off Notes: Back returns to Notes rather than leaving the app.
  useLayerHistory(tab !== "notes", () => setTab("notes"));

  const openNote = useCallback((path: string, edit: boolean, focusBody = false) => {
    setTab("notes");
    setStack((s) => [...s, { id: ++entryId, path, edit, focusBody }]);
  }, []);
  const closeTop = useCallback(() => {
    setStack((s) => s.slice(0, -1));
    setVersion((v) => v + 1);
  }, []);

  // A different space has different notes: close what was open.
  const lastSpace = useRef(spaceId);
  if (lastSpace.current !== spaceId) {
    lastSpace.current = spaceId;
    if (stack.length) setStack([]);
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
        <Placeholder hidden={tab !== "tasks"} eyebrow="WORK" title="Tasks" icon="tasks" text="Tasks aren't in the mobile app yet. Use the desktop for now." />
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
