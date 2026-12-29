import { useCallback, useEffect, useRef, useState } from "react";

import CopilotTab, { type ChatCommand } from "./chat/CopilotTab";
import { BottomNav, ConnectionBanner, TopBar, type Tab } from "./components/Shell";
import { useToast } from "./components/ui";
import { useLayerHistory, useVisualViewportHeight } from "./lib/platform";
import { useVoiceActions } from "./lib/voiceContext";
import FloatingListenPill from "./notes/FloatingListenPill";
import { parseShareUrlParams, payloadFromParams, takeSharedPayload, withoutShareParams, type SharedPayload } from "./lib/shareInbox";
import NoteScreen, { type NoteEntry, type NoteReturn } from "./notes/NoteScreen";
import NotesBrowser, { type NotesBrowserHandle } from "./notes/NotesBrowser";
import { useSpace } from "./lib/space";
import ShareReceiverSheet from "./share/ShareReceiverSheet";
import TasksTab from "./tasks/TasksTab";

let entryId = 0;
/** The on-screen keyboard is up when the visible viewport is this much shorter than the tallest it has been. */
const KEYBOARD_PX = 150;

/** The companion: Notes (browser, viewer, editor), Tasks (list, board, task sheet) and Co-Pilot (streaming chat), plus the share-target sheet. */
export default function App() {
  const [tab, setTab] = useState<Tab>("notes");
  const [stack, setStack] = useState<NoteEntry[]>([]);
  const [version, setVersion] = useState(0);
  // Set when Back from a note opened from a task sheet returns to Tasks: that sheet opens again.
  const [reopen, setReopen] = useState<{ taskId: number; n: number } | null>(null);
  const [chatCommand, setChatCommand] = useState<ChatCommand | null>(null);
  const [lastNotePath, setLastNotePath] = useState<string | null>(null);
  const [share, setShare] = useState<SharedPayload | null>(null);
  const browser = useRef<NotesBrowserHandle>(null);
  const vvh = useVisualViewportHeight();
  // The tallest the visible viewport has been at this width: shorter than that by a keyboard's height means the keyboard is up.
  const maxVvh = useRef({ width: window.innerWidth, height: vvh });
  if (maxVvh.current.width !== window.innerWidth) maxVvh.current = { width: window.innerWidth, height: vvh };
  else if (vvh > maxVvh.current.height) maxVvh.current.height = vvh;
  const { spaceId, setSpaceId, spaces } = useSpace();
  const toast = useToast();
  const voice = useVoiceActions();

  // A recording finished: its note may have been renamed after the meeting's topic, so the open screen and the lists follow it.
  const { onResult } = voice;
  useEffect(
    () =>
      onResult((_id, result, session) => {
        if (result.note_path && result.note_path !== session.notePath) {
          const to = result.note_path;
          setStack((s) => s.map((e) => (e.path === session.notePath ? { ...e, path: to } : e)));
          setLastNotePath((cur) => (cur === session.notePath ? to : cur));
        }
        setVersion((v) => v + 1);
      }),
    [onResult],
  );

  /** The floating pill's tap: back to the meeting note, whether it's under other notes or not open at all. */
  const showNote = (path: string) => {
    setTab("notes");
    const at = stackRef.current.findIndex((e) => e.path === path);
    if (at >= 0) setStack((s) => s.slice(0, at + 1).map((e, i) => (i === at ? { ...e, edit: true } : e)));
    else openNote(path, true);
  };

  // Tasks and Co-Pilot sit one step off Notes: Back returns to Notes rather than leaving the app.
  useLayerHistory(tab !== "notes", () => setTab("notes"));

  const openNote = useCallback((path: string, edit: boolean, focusBody = false, returnTo?: NoteReturn) => {
    setTab("notes");
    setStack((s) => [...s, { id: ++entryId, path, edit, focusBody, returnTo }]);
  }, []);
  // A Quick note opens at once, with no file: the first words create it (in `folder`).
  const quickNote = useCallback((folder: string) => {
    setTab("notes");
    setStack((s) => [...s, { id: ++entryId, path: "", edit: true, focusBody: true, quickFolder: folder }]);
  }, []);
  const stackRef = useRef(stack);
  stackRef.current = stack;
  const closeTop = useCallback(() => {
    const top = stackRef.current[stackRef.current.length - 1];
    setStack((s) => s.slice(0, -1));
    setVersion((v) => v + 1);
    // A note opened from a task goes back to that task, and one opened from a chat back to the chat.
    if (top?.returnTo) {
      setTab(top.returnTo.tab);
      if (top.returnTo.tab === "tasks") setReopen({ taskId: top.returnTo.taskId, n: Date.now() });
    }
  }, []);

  // Co-Pilot: a note's References open a conversation there, or start one linked to the note. The note stays open underneath, so Back returns to it.
  const chatN = useRef(0);
  const openChat = useCallback((threadId: string) => {
    setChatCommand({ kind: "open", threadId, n: ++chatN.current });
    setTab("copilot");
  }, []);
  const newChat = useCallback((notePath: string, prompt?: string) => {
    setChatCommand({ kind: "new", notePath, ...(prompt ? { prompt } : {}), n: ++chatN.current });
    setTab("copilot");
  }, []);

  // A different space has different notes and conversations: close what was open.
  const lastSpace = useRef(spaceId);
  if (lastSpace.current !== spaceId) {
    lastSpace.current = spaceId;
    if (stack.length) setStack([]);
    if (reopen) setReopen(null);
    if (lastNotePath) setLastNotePath(null);
    if (chatCommand) setChatCommand(null);
  }

  const top = stack[stack.length - 1];
  useEffect(() => {
    if (top) setLastNotePath(top.path);
  }, [top?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  // The Web Share Target: the service worker parks an OS share and redirects to `?share=<id>`; `?url=` / `?text=` work the same by hand.
  useEffect(() => {
    const consume = () => {
      const params = parseShareUrlParams(window.location.search);
      if (!params) return;
      // Consumed once: a reload must not open the sheet again.
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${withoutShareParams(window.location.search)}${window.location.hash}`);
      if (params.shareId) {
        takeSharedPayload(params.shareId)
          .then((payload) => (payload ? setShare(payload) : toast("That share is no longer available.", "error")))
          .catch(() => toast("Couldn't read the shared item.", "error"));
      } else {
        setShare(payloadFromParams(params));
      }
    };
    consume();
    window.addEventListener("popstate", consume);
    // A native share intent (the Capacitor build, Milestone 4) hands its payload over the same way.
    const onPayload = (e: Event) => setShare((e as CustomEvent<SharedPayload>).detail);
    window.addEventListener("copilot:share-payload", onPayload);
    return () => {
      window.removeEventListener("popstate", consume);
      window.removeEventListener("copilot:share-payload", onPayload);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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

  // A note can stay open under the Co-Pilot tab (Back returns to it); its editor chrome only shows on Notes.
  const onNotes = tab === "notes";
  const editing = onNotes && !!top?.edit;
  const typing = document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement;
  const keyboard = tab === "copilot" && typing && vvh < maxVvh.current.height - KEYBOARD_PX;

  return (
    <div className="flex flex-col overflow-hidden" style={{ height: vvh, background: "#0F171C", paddingTop: "var(--sat)", paddingLeft: "var(--sal)", paddingRight: "var(--sar)" }}>
      {!(top && onNotes) && <TopBar />}
      <ConnectionBanner />
      <main className="relative flex min-h-0 flex-1 flex-col bg-background">
        <NotesBrowser ref={browser} version={version} hidden={tab !== "notes"} inert={stack.length > 0} onOpenNote={openNote} onQuickNote={quickNote} />
        <TasksTab hidden={tab !== "tasks"} reopen={reopen} onOpenNote={(path, returnTo) => openNote(path, false, false, returnTo)} />
        {/* Always mounted: a stream in flight carries on while another tab is up. A new space starts a fresh chat. */}
        <CopilotTab
          key={spaceId}
          hidden={tab !== "copilot"}
          command={chatCommand}
          lastNotePath={lastNotePath}
          onOpenNote={(path) => openNote(path, false, false, { tab: "copilot" })}
          onNoteWritten={() => setVersion((v) => v + 1)}
        />
        {stack.map((entry, i) => (
          <NoteScreen
            key={entry.id}
            entry={entry}
            active={i === stack.length - 1 && onNotes}
            onClose={closeTop}
            onSetEdit={(edit, focusBody = false) => setStack((s) => s.map((e) => (e.id === entry.id ? { ...e, edit, focusBody } : e)))}
            onOpenNote={(path) => openNote(path, false)}
            onOpenChat={openChat}
            onNewChat={newChat}
            onPath={(path) => setStack((s) => s.map((e) => (e.id === entry.id ? { ...e, path } : e)))}
            onChanged={() => setVersion((v) => v + 1)}
          />
        ))}
        <FloatingListenPill onOpenNote={showNote} leaveRoomForFab={onNotes && !top} />
      </main>
      {!editing && !keyboard && <BottomNav tab={tab} onTab={onTab} />}
      {share && (
        <ShareReceiverSheet
          key={share.id}
          payload={share}
          onClose={() => setShare(null)}
          onSaved={(path, sid) => {
            setShare(null);
            setVersion((v) => v + 1);
            if (sid === spaceId) openNote(path, false);
            else {
              setSpaceId(sid);
              toast(`Saved to ${spaces.find((s) => s.id === sid)?.name ?? "that space"}`);
            }
          }}
        />
      )}
    </div>
  );
}
