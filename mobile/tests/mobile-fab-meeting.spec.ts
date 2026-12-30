/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect, test, type Page } from "@playwright/test";

import { bootChat, ChatState, streamRequests, waitStream } from "./chatRoutes";
import { Mock } from "./fixtures";
import { bootNotes, calls, dialog, shot } from "./helpers";

// Chromium's fake microphone: a real MediaRecorder runs with no hardware and no prompt.
test.use({ launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] }, permissions: ["microphone"] });

const create = (page: Page) => page.getByRole("button", { name: "Create", exact: true });
const item = (page: Page, name: string) => page.getByRole("menuitem", { name });
const noteCreates = (mock: Mock) => calls(mock, "POST", /^\/api\/notes$/);
const state = (page: Page) => page.getByTestId("save-state");

async function openMeetingSheet(page: Page) {
  await create(page).click();
  await item(page, "Meeting minutes").click();
  await expect(dialog(page, "Meeting minutes")).toBeVisible();
}

/** "Use defaults": mic first, then the note, then the editor with the recording running in its widget. */
async function startDefaults(page: Page) {
  await openMeetingSheet(page);
  await dialog(page, "Meeting minutes").getByRole("button", { name: "Use defaults" }).click();
  await expect(page.getByTestId("note-editor")).toBeVisible();
  await expect(page.getByTestId("listen-widget")).toHaveAttribute("data-state", "recording");
}

/** Opens the collapsed Listen bar (the default while recording) into its compact controls row. */
async function expandBar(page: Page) {
  const w = page.getByTestId("listen-widget");
  if (await w.getByTestId("listen-collapsed").count()) await w.getByTestId("listen-collapsed").click();
  await expect(w.getByTestId("listen-expanded")).toBeVisible();
  return w;
}

/** Stops the running recording from the widget, expanding it first when needed. */
async function stopFromWidget(page: Page) {
  const w = await expandBar(page);
  await w.getByRole("button", { name: "Stop recording" }).click();
  return w;
}

test.describe("create menu (speed dial)", () => {
  test("three pills above the brass button, bottom-to-top Quick note, New note, Meeting minutes; Escape, scrim and Back close it", async ({ page }) => {
    const { errors } = await bootNotes(page);
    const fab = create(page);
    await expect(fab).toHaveAttribute("aria-haspopup", "menu");
    await expect(fab).toHaveAttribute("aria-expanded", "false");
    await fab.click();
    await expect(page.getByRole("button", { name: "Close create menu" })).toHaveAttribute("aria-expanded", "true");
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveCount(3);
    await page.waitForTimeout(350);
    const boxes = await Promise.all(["Meeting minutes", "New note", "Quick note"].map(async (n) => (await item(page, n).boundingBox())!));
    // Top to bottom on screen, the nearest to the thumb last, each a compact 40px tall, right-aligned.
    expect(boxes[0].y).toBeLessThan(boxes[1].y);
    expect(boxes[1].y).toBeLessThan(boxes[2].y);
    for (const b of boxes) {
      expect(b.height).toBeGreaterThanOrEqual(39.5);
      expect(b.height).toBeLessThanOrEqual(41);
      expect(b.x + b.width).toBeCloseTo(390 - 16, 0);
    }
    const fabBox = (await page.getByRole("button", { name: "Close create menu" }).boundingBox())!;
    expect(fabBox.width).toBe(48);
    expect(boxes[2].y + boxes[2].height).toBeLessThan(fabBox.y);
    await expect(item(page, "Quick note")).toBeFocused();
    await shot(page, "fab-01-speed-dial");

    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(create(page)).toBeFocused();

    await create(page).click();
    await page.getByTestId("dial-scrim").click({ position: { x: 20, y: 200 } });
    await expect(menu).toHaveCount(0);

    // Android Back closes the menu before anything else.
    await create(page).click();
    await page.goBack();
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();

    await create(page).click();
    await item(page, "New note").click();
    await expect(dialog(page, "New note")).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe("quick note", () => {
  test("opens blank with the cursor in the body; Back with nothing typed makes no note", async ({ page }) => {
    const { mock, errors } = await bootNotes(page);
    await create(page).click();
    await item(page, "Quick note").click();
    await expect(page.getByTestId("note-editor")).toBeVisible();
    await expect(page.getByLabel("Title")).toHaveAttribute("placeholder", "Untitled");
    await expect(page.locator(".ProseMirror")).toBeFocused();
    await expect(state(page)).toContainText("Draft · not saved");
    const pill = page.getByTestId("quick-folder");
    await expect(pill).toContainText("Inbox");
    const pb = (await pill.boundingBox())!;
    expect(pb.height).toBeGreaterThanOrEqual(34);
    expect(pb.height).toBeLessThanOrEqual(38);
    // Slim header (44px) with compact Publish (32px).
    expect((await page.getByTestId("note-editor").locator("header").boundingBox())!.height).toBeCloseTo(44, 0);
    expect((await page.getByRole("button", { name: "Publish", exact: true }).boundingBox())!.height).toBeCloseTo(32, 0);
    await shot(page, "fab-02-quick-note-empty");
    // Whitespace alone is still nothing.
    await page.keyboard.type("   ");
    await page.waitForTimeout(2400);
    await expect(state(page)).toContainText("Draft · not saved");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
    expect(noteCreates(mock)).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test("the first words create it once in the chosen folder, with no title, and later edits are saved to it", async ({ page }) => {
    const { mock } = await bootNotes(page);
    await create(page).click();
    await item(page, "Quick note").click();
    // Redirect before typing.
    await page.getByTestId("quick-folder").click();
    await expect(dialog(page, "Choose folder")).toBeVisible();
    await page.getByRole("radio", { name: /Notes-in/ }).first().click();
    await page.getByRole("button", { name: /^Use Notes-in/ }).click();
    await expect(page.getByTestId("quick-folder")).toContainText("C7801/Notes-in");
    await page.locator(".ProseMirror").click();
    await page.keyboard.type("Ask the yard about keel plates");
    await expect(state(page)).toHaveAttribute("data-state", "saved", { timeout: 6000 });
    await page.keyboard.type(" and the weld spec");
    await expect(state(page)).toHaveAttribute("data-state", "saved", { timeout: 6000 });
    const creates = noteCreates(mock);
    expect(creates).toHaveLength(1);
    const body = creates[0].body as Record<string, unknown>;
    expect(String(body.path)).toMatch(/^C7801\/Notes-in\/Quick note \d{4}-\d\d-\d\d \d\d-\d\d$/);
    expect(body).toMatchObject({ space_id: 1, content: "Ask the yard about keel plates", unique: true });
    expect("title" in body).toBe(false);
    // The folder pill is gone once the file exists; the rest went through the normal save.
    await expect(page.getByTestId("quick-folder")).toHaveCount(0);
    expect(mock.puts.some((p) => String(p.content).includes("and the weld spec"))).toBe(true);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    expect(noteCreates(mock)).toHaveLength(1);
  });

  test("Back flushes a draft that was typed but not yet saved", async ({ page }) => {
    const { mock } = await bootNotes(page);
    await create(page).click();
    await item(page, "Quick note").click();
    await page.keyboard.type("Typed and left at once");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect.poll(() => noteCreates(mock).length).toBe(1);
    expect((noteCreates(mock)[0].body as any).path).toMatch(/^Inbox\/Quick note /);
  });

  test("the space's own quick-notes folder is used", async ({ page }) => {
    const mock = new Mock();
    mock.spaces[0].default_folders = { quick_notes: "Scratch/Fast", meeting_notes: "Minutes" };
    await bootNotes(page, mock);
    await create(page).click();
    await item(page, "Quick note").click();
    await expect(page.getByTestId("quick-folder")).toContainText("Scratch/Fast");
    await page.keyboard.type("hello");
    await expect.poll(() => noteCreates(mock).length).toBe(1);
    expect((noteCreates(mock)[0].body as any).path).toMatch(/^Scratch\/Fast\/Quick note /);
  });
});

test.describe("meeting minutes", () => {
  test("setup sheet: fields, sticky footer, fits with the keyboard up (390×520)", async ({ page }) => {
    const { mock, errors } = await bootNotes(page);
    await openMeetingSheet(page);
    const sheet = dialog(page, "Meeting minutes");
    await expect(sheet.getByLabel("Meeting title")).toBeFocused();
    await expect(sheet.getByLabel("Meeting title")).toHaveAttribute("placeholder", "Meeting title (optional)");
    await expect(sheet).toContainText("Meetings");
    await expect(sheet).toContainText("Saves to Meetings · auto-title from topic");
    const start = sheet.getByRole("button", { name: /Start Meeting & Listen/ });
    const defaults = sheet.getByRole("button", { name: "Use defaults" });
    expect((await start.boundingBox())!.height).toBeCloseTo(40, 0);
    expect((await defaults.boundingBox())!.height).toBeCloseTo(36, 0);
    await shot(page, "fab-03-meeting-setup");

    await page.setViewportSize({ width: 390, height: 520 });
    await expect(start).toBeInViewport();
    await expect(defaults).toBeInViewport();
    await expect(sheet.getByLabel("Meeting title")).toBeInViewport();
    await shot(page, "fab-04-meeting-setup-keyboard");

    // A typed title turns "Use defaults" off.
    await sheet.getByLabel("Meeting title").fill("Board review");
    await expect(defaults).toBeDisabled();
    await sheet.getByLabel("Meeting title").fill("");
    await expect(defaults).toBeEnabled();
    expect(noteCreates(mock)).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test("a refused microphone leaves the sheet open with the reason and creates no note", async ({ page }) => {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
    });
    const { mock } = await bootNotes(page);
    await openMeetingSheet(page);
    await dialog(page, "Meeting minutes").getByRole("button", { name: /Start Meeting & Listen/ }).click();
    await expect(dialog(page, "Meeting minutes").getByRole("alert")).toContainText("microphone isn't allowed");
    expect(noteCreates(mock)).toHaveLength(0);
  });

  test("a title already in use frees the microphone and keeps the sheet; the pill never shows", async ({ page }) => {
    const { mock } = await bootNotes(page);
    await openMeetingSheet(page);
    const sheet = dialog(page, "Meeting minutes");
    await sheet.getByLabel("Meeting title").fill("Weekly sync");
    await sheet.getByRole("button", { name: /Destination folder|^Meetings/ }).first().click();
    await page.getByRole("radio", { name: /Meetings/ }).click();
    await page.getByRole("button", { name: /^Use Meetings/ }).click();
    await sheet.getByRole("button", { name: /Start Meeting & Listen/ }).click();
    await expect(sheet.getByRole("alert")).toContainText("already exists");
    await expect(page.getByTestId("listen-pill")).toHaveCount(0);
    expect(noteCreates(mock)[0].body).toMatchObject({ unique: false, title: "Weekly sync" });
    // Retry with another title: works, so the microphone really was released.
    await sheet.getByLabel("Meeting title").fill("Weekly sync 2");
    await sheet.getByRole("button", { name: /Start Meeting & Listen/ }).click();
    await expect(page.getByTestId("listen-widget")).toHaveAttribute("data-state", "recording");
  });

  test("Use defaults: mic, note in Meetings with an idle listen block, recording widget, floating pill when away, Stop saves the note first, auto-title, transcript, tagging", async ({ page }) => {
    const { mock, errors } = await bootNotes(page);
    await startDefaults(page);

    const create1 = noteCreates(mock)[0].body as any;
    expect(create1.path).toMatch(/^Meetings\/Untitled Meeting on \d{1,2} [A-Z][a-z]+ \d{4}, \d\d-\d\d$/);
    expect(create1.unique).toBe(true);
    expect(create1.title).toMatch(/^Untitled Meeting on \d{1,2} [A-Z][a-z]+ \d{4}, \d\d:\d\d$/);
    expect(create1.content).toMatch(/^```listen\n\{"id":"lw_[0-9a-f]{12}","status":"idle","source":"mic"\}\n```\n\n$/);

    // Recording starts collapsed to a thin horizontal line with a glowing brass dot; the logo glows in the note header.
    const widget = page.getByTestId("listen-widget");
    const bar = widget.getByTestId("listen-collapsed");
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute("aria-expanded", "false");
    expect((await bar.boundingBox())!.height).toBeCloseTo(36, 0);
    await expect(bar).toContainText("Meeting in progress, taking notes");
    await expect(widget.getByTestId("waveform")).toHaveCount(0);
    await expect(page.getByTestId("listen-pill")).toHaveCount(0);
    await expect(page.getByTestId("note-meeting-indicator")).toBeVisible();
    await expect(page.getByTestId("recording-logo")).toHaveCount(0);
    await expect(page.getByTestId("note-recording-logo")).toHaveCount(0);
    // Discreet: no border, no card background, no LISTEN/PAUSED text, no microphone: only the hairline and the dot.
    const cs = await widget.evaluate((el) => {
      const c = getComputedStyle(el);
      return { border: c.borderTopWidth, bg: c.backgroundColor };
    });
    expect(cs).toEqual({ border: "0px", bg: "rgba(0, 0, 0, 0)" });
    await expect(widget).not.toContainText(/LISTEN|PAUSED/);
    await expect(widget.locator("svg")).toHaveCount(0);
    await shot(page, "fab-05a-meeting-recording-collapsed");

    // Expanded: one compact row of controls.
    await bar.click();
    await expect(widget.getByTestId("listen-expanded")).toBeVisible();
    await expect(widget.getByTestId("waveform")).toBeVisible();
    await expect(widget.getByRole("timer")).toBeVisible();
    expect(await widget.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("0px");
    await expect(widget).not.toContainText(/LISTEN|PAUSED/);
    for (const name of ["Pause recording", "Stop recording", "Collapse the Listen bar"]) {
      const b = (await widget.getByRole("button", { name }).boundingBox())!;
      expect(b.width).toBeCloseTo(32, 0);
      expect(b.height).toBeCloseTo(32, 0);
    }
    const wave = (await widget.getByTestId("waveform").boundingBox())!;
    expect(wave.height).toBeCloseTo(24, 0);
    // Collapse and expand again.
    await widget.getByRole("button", { name: "Collapse the Listen bar" }).click();
    await expect(widget.getByTestId("listen-collapsed")).toBeVisible();
    await widget.getByTestId("listen-collapsed").click();
    await expect(widget.getByTestId("listen-expanded")).toBeVisible();
    await page.waitForTimeout(1300);
    await expect(widget.getByRole("timer")).not.toHaveText("00:00");
    await widget.getByRole("button", { name: "Pause recording" }).click();
    await expect(widget).toHaveAttribute("data-state", "paused");
    await widget.getByRole("button", { name: "Collapse the Listen bar" }).click();
    await expect(widget.getByTestId("listen-collapsed")).toContainText("Meeting paused");
    await widget.getByTestId("listen-collapsed").click();
    await widget.getByRole("button", { name: "Resume recording" }).click();
    await expect(widget).toHaveAttribute("data-state", "recording");
    await shot(page, "fab-05-meeting-recording-widget");

    // Typed during the meeting, then straight to Stop (before any autosave could run).
    await page.locator(".ProseMirror > p").last().click();
    await page.keyboard.type("Hull framing spacing agreed");
    await widget.getByRole("button", { name: "Stop recording" }).click();
    await expect(widget).toHaveAttribute("data-state", "completed", { timeout: 10_000 });
    await expect(page.getByTestId("note-meeting-indicator")).toHaveCount(0);
    const up = mock.transcribed[0];
    expect(up.autoTitle).toBe("true");
    expect(up.noteContentAtUpload).toContain("Hull framing spacing agreed");
    expect(up.noteContentAtUpload).toContain("```listen");

    // The note followed the rename: title in the box, widget completed, audio player, transcript.
    await expect(page.getByLabel("Title")).toHaveValue("Hull framing and stability review");
    // The screen followed the rename without ever asking for the old path.
    await expect(page.getByText("This note isn't here any more")).toHaveCount(0);
    // Only the one GET made when the note first opened: nothing re-read the old path after the rename.
    expect(calls(mock, "GET", /^\/api\/notes\/file\?.*Untitled%20Meeting%20on/)).toHaveLength(1);
    await expect(widget.locator("audio")).toHaveAttribute("src", "/api/voice/audio/rec_1.webm");
    await widget.getByRole("button", { name: /Transcript/ }).click();
    await expect(widget.getByTestId("transcript")).toContainText("Agreed, stability first.");
    await expect(page.locator(".ProseMirror")).toContainText("Hull framing spacing agreed");
    expect(Object.keys(mock.notes)).toContain("Meetings/Hull framing and stability review.md");
    await widget.scrollIntoViewIfNeeded();
    // Playback bar: full duration up front, progress grows while playing, seeking works.
    const player = widget.getByTestId("audio-player");
    await expect(player).toBeVisible();
    await expect(widget.getByTestId("audio-time")).toHaveText("00:00 / 00:15");
    await player.getByRole("button", { name: "Play audio" }).click();
    await expect(widget.getByTestId("audio-time")).not.toHaveText(/^00:00 \//, { timeout: 5000 });
    await expect.poll(async () => parseFloat((await widget.getByTestId("audio-progress").evaluate((el) => (el as HTMLElement).style.width)) || "0")).toBeGreaterThan(0);
    await player.getByRole("button", { name: "Pause audio" }).click();
    await player.getByLabel("Playback position").evaluate((el: HTMLInputElement) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(el, "10");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect(widget.getByTestId("audio-time")).toHaveText("00:10 / 00:15");
    // Rendered fill is about two thirds of the track (not forced to 100% by note-body CSS).
    const fill = (await widget.getByTestId("audio-progress").boundingBox())!;
    const track = (await widget.getByLabel("Playback position").boundingBox())!;
    expect(fill.width / track.width).toBeGreaterThan(0.6);
    expect(fill.width / track.width).toBeLessThan(0.73);
    await shot(page, "fab-07-listen-completed");

    // Speaker tagging: snippet play, a name, one Save.
    await widget.getByRole("button", { name: /Tag speakers/ }).click();
    const sheet = dialog(page, "Tag speakers");
    await expect(sheet.getByTestId("speaker-row")).toHaveCount(2);
    await sheet.getByLabel("Name for Participant 1").fill("Rui");
    await shot(page, "fab-08-speaker-tag-sheet");
    await sheet.getByLabel("Name for Participant 1").fill("Rui Alves");
    await sheet.getByRole("button", { name: /Save 1 change/ }).click();
    await expect(sheet).toHaveCount(0);
    expect(mock.voiceTags).toHaveLength(1);
    expect(mock.voiceTags[0].kind).toBe("tag");
    expect(mock.voiceTags[0].body).toMatchObject({ speaker_id: "Participant 1", alias: "Rui Alves", widget_id: up.widgetId, space_id: 1 });
    await expect(widget.getByLabel("Participants")).toContainText("Rui Alves");
    await expect(widget.getByRole("button", { name: /Tag speakers/ })).not.toContainText("(");
    expect(errors).toEqual([]);
  });

  test("the top-bar meeting icon follows the recording around the app and returns to the note; no glowing logo or floating pill exists", async ({ page }) => {
    const { mock } = await bootNotes(page);
    await expect(page.getByTestId("meeting-indicator")).toHaveCount(0);
    await startDefaults(page);
    // On the meeting note: the icon sits strictly left of the Co-Pilot button.
    const meetingBox = (await page.getByTestId("note-meeting-indicator").boundingBox())!;
    const chatBox = (await page.getByTestId("note-open-copilot").boundingBox())!;
    expect(meetingBox.x + meetingBox.width).toBeLessThanOrEqual(chatBox.x + 2);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
    const icon = page.getByTestId("meeting-indicator");
    await expect(icon).toBeVisible();
    await expect(icon).toHaveAttribute("data-state", "recording");
    await expect(icon).toHaveAttribute("aria-label", /Meeting in progress/);
    await expect(icon.getByRole("status")).toHaveText("Meeting in progress");
    await expect(page.getByTestId("recording-logo")).toHaveCount(0);
    await expect(page.getByTestId("listen-pill")).toHaveCount(0);
    const l = (await icon.boundingBox())!;
    expect(l.width).toBeCloseTo(36, 0);
    expect(l.x).toBeGreaterThan(200);
    expect(l.y).toBeLessThan(60);
    await shot(page, "fab-06-recording-topbar-icon");

    // Across tabs.
    await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Tasks" }).click();
    await expect(page.getByTestId("meeting-indicator")).toBeVisible();
    await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Co-Pilot" }).click();
    await expect(page.getByTestId("meeting-indicator")).toBeVisible();

    // A second meeting can't start while this one runs.
    await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Notes" }).click();
    await create(page).click();
    await item(page, "Meeting minutes").click();
    await dialog(page, "Meeting minutes").getByRole("button", { name: "Use defaults" }).click();
    await expect(dialog(page, "Meeting minutes").getByRole("alert")).toContainText("already running");
    expect(noteCreates(mock)).toHaveLength(1);
    await page.keyboard.press("Escape");

    // Tapping it goes back to the meeting note, which shows its own icon and the collapsed line.
    await page.getByTestId("meeting-indicator").click();
    await expect(page.getByTestId("note-editor")).toBeVisible();
    await expect(page.getByTestId("listen-widget")).toHaveAttribute("data-state", "recording");
    const ni = page.getByTestId("note-meeting-indicator");
    await expect(ni).toBeVisible();
    expect((await ni.boundingBox())!.width).toBeCloseTo(36, 0);
    await expect(page.getByTestId("listen-collapsed")).toBeVisible();
    // On the meeting note, the icon expands the line.
    await ni.click();
    await expect(page.getByTestId("listen-expanded")).toBeVisible();
    await page.getByTestId("listen-widget").getByRole("button", { name: "Pause recording" }).click();
    await expect(page.getByTestId("note-meeting-indicator")).toHaveAttribute("data-state", "paused");
    await page.getByTestId("listen-widget").getByRole("button", { name: "Resume recording" }).click();
    await expect(page.getByTestId("note-meeting-indicator")).toHaveAttribute("data-state", "recording");

    await stopFromWidget(page);
    await expect(page.getByTestId("listen-widget")).toHaveAttribute("data-state", "completed", { timeout: 10_000 });
    await expect(page.getByTestId("note-meeting-indicator")).toHaveCount(0);
    await expect(page.getByTestId("meeting-indicator")).toHaveCount(0);
  });

  test("a title typed during the meeting is never replaced by the generated one", async ({ page }) => {
    const { mock } = await bootNotes(page);
    await startDefaults(page);
    await page.getByLabel("Title").fill("My own title");
    await expect.poll(() => mock.puts.some((p) => p.title === "My own title"), { timeout: 6000 }).toBe(true);
    await stopFromWidget(page);
    await expect(page.getByTestId("listen-widget")).toHaveAttribute("data-state", "completed", { timeout: 10_000 });
    expect(mock.transcribed[0].autoTitle).toBe("false");
    // The upload named the note where it then was (after the user's rename).
    expect(mock.transcribed[0].noteField).toBe("Meetings/My own title.md");
    await expect(page.getByLabel("Title")).toHaveValue("My own title");
  });

  test("a meeting started with a title keeps it (auto-title off)", async ({ page }) => {
    const { mock } = await bootNotes(page);
    await openMeetingSheet(page);
    const sheet = dialog(page, "Meeting minutes");
    await sheet.getByLabel("Meeting title").fill("Board review");
    await sheet.getByLabel("Meeting title").press("Enter");
    await expect(page.getByTestId("listen-widget")).toHaveAttribute("data-state", "recording");
    expect(noteCreates(mock)[0].body).toMatchObject({ path: "Meetings/Board review", title: "Board review", unique: false });
    await stopFromWidget(page);
    await expect(page.getByTestId("listen-widget")).toHaveAttribute("data-state", "completed", { timeout: 10_000 });
    expect(mock.transcribed[0].autoTitle).toBe("false");
    expect(Object.keys(mock.notes)).toContain("Meetings/Board review.md");
  });

  test("a transcript too short to name keeps the note where it is", async ({ page }) => {
    const mock = new Mock();
    mock.voiceTitle = null;
    await bootNotes(page, mock);
    await startDefaults(page);
    await stopFromWidget(page);
    await expect(page.getByTestId("listen-widget")).toHaveAttribute("data-state", "completed", { timeout: 10_000 });
    expect(Object.keys(mock.notes).some((k) => k.startsWith("Meetings/Untitled Meeting on ") && !k.includes("```"))).toBe(true);
  });

  test("the Published view shows the finished meeting read-only; an unrecorded one says so", async ({ page }) => {
    const mock = new Mock();
    mock.notes["Minutes/Done.md"] = {
      frontmatter: { title: "Done", state: "published" },
      content: '```listen\n{"id":"lw_aaaaaaaaaaaa","status":"completed","source":"mic","duration":15,"audio_url":"/api/voice/audio/rec_1.webm","participants":[{"speaker_id":"Participant 1","display_name":"Participant 1","is_tagged":false,"snippet_url":"/api/voice/snippets/s.wav"}],"dialogue":"[00:00 - 00:09] **Participant 1:** Hello there"}\n```\n',
      modified: new Date().toISOString(),
    };
    mock.notes["Minutes/Empty.md"] = { frontmatter: { title: "Empty", state: "published" }, content: '```listen\n{"id":"lw_bbbbbbbbbbbb","status":"idle","source":"mic"}\n```\n', modified: new Date().toISOString() };
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "Minutes" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Done" }).first().getByRole("button").first().click();
    const w = page.getByTestId("listen-widget");
    await expect(w.getByTestId("audio-player")).toBeVisible();
    await expect(w.getByRole("button", { name: "Start listening" })).toHaveCount(0);
    await expect(w.getByRole("button", { name: /Tag speakers/ })).toBeVisible();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("treeitem").filter({ hasText: "Empty" }).first().getByRole("button").first().click();
    await expect(page.getByTestId("listen-widget")).toContainText("No recording yet · tap Edit to record");
  });

  const DONE = '```listen\n{"id":"lw_aaaaaaaaaaaa","status":"completed","source":"mic","duration":15,"audio_url":"/api/voice/audio/rec_1.webm","participants":[],"dialogue":"[00:00 - 00:09] **Ana:** Hello there from the transcript turn"}\n```\n';

  /** A real pointer drag across the first turn's text, then what the page actually has selected. */
  async function dragSelect(page: Page) {
    const t = page.getByTestId("transcript");
    await expect(t).toBeVisible();
    const para = t.locator("li p").first();
    const b = (await para.boundingBox())!;
    await page.mouse.move(b.x + 1, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + Math.min(b.width - 2, 220), b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    return page.evaluate(() => ({ text: window.getSelection()?.toString().trim() ?? "", nodes: document.querySelectorAll(".ProseMirror-selectednode").length }));
  }

  test("transcript text can be drag-selected in the Draft editor and the Published view", async ({ page }) => {
    const mock = new Mock();
    mock.notes["Minutes/Done.md"] = { frontmatter: { title: "Done", state: "draft" }, content: DONE, modified: new Date().toISOString() };
    mock.notes["Minutes/Pub.md"] = { frontmatter: { title: "Pub", state: "published" }, content: DONE.replace("lw_aaaaaaaaaaaa", "lw_cccccccccccc"), modified: new Date().toISOString() };
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "Minutes" }).first().getByRole("button").first().click();

    // Draft: opens in the editor.
    await page.getByRole("treeitem").filter({ hasText: "Done" }).first().getByRole("button").first().click();
    await expect(page.getByTestId("note-editor")).toBeVisible();
    await page.locator(".ProseMirror").focus();
    await page.getByTestId("listen-widget").getByRole("button", { name: /Transcript/ }).click();
    const draft = await dragSelect(page);
    expect(draft.text).toContain("Hello");
    expect(draft.nodes).toBe(0);
    await shot(page, "fab-09-transcript-selection-draft");

    // Published: the read-only viewer.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("treeitem").filter({ hasText: "Pub" }).first().getByRole("button").first().click();
    await expect(page.getByTestId("note-viewer")).toBeVisible();
    await page.getByTestId("listen-widget").getByRole("button", { name: /Transcript/ }).click();
    const pub = await dragSelect(page);
    expect(pub.text).toContain("Hello");
    expect(pub.nodes).toBe(0);
  });

  test("Summarize opens Co-Pilot with the note linked and sends the question", async ({ page }) => {
    const mock = new Mock();
    mock.notes["Minutes/Done.md"] = {
      frontmatter: { title: "Done", state: "draft" },
      content: '```listen\n{"id":"lw_aaaaaaaaaaaa","status":"completed","source":"mic","duration":15,"audio_url":"/api/voice/audio/rec_1.webm","participants":[],"dialogue":"[00:00 - 00:09] **Ana:** Hello there"}\n```\n',
      modified: new Date().toISOString(),
    };
    await bootChat(page, new ChatState(), mock, { open: false });
    await page.getByRole("treeitem").filter({ hasText: "Minutes" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Done" }).first().getByRole("button").first().click();
    const widget = page.getByTestId("listen-widget");
    // All three Co-Pilot chips sit on one row at 390px, compact, with Decisions fully inside the card.
    const card = (await widget.boundingBox())!;
    const rows = new Set<number>();
    for (const label of ["Summarize", "Action items", "Decisions"]) {
      const chip = widget.getByRole("button", { name: label });
      await expect(chip).toBeVisible();
      await expect(chip).toBeInViewport({ ratio: 1 });
      const b = (await chip.boundingBox())!;
      expect(b.height).toBeCloseTo(32, 0);
      expect(b.x + b.width).toBeLessThanOrEqual(card.x + card.width);
      rows.add(Math.round(b.y));
    }
    expect(rows.size).toBe(1);
    const strip = widget.getByLabel("Ask Co-Pilot");
    expect(await strip.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect((await widget.getByTestId("audio-player").boundingBox())!.height).toBeCloseTo(36, 0);
    await widget.getByRole("button", { name: "Summarize" }).click();
    await expect(page.getByTestId("copilot-tab")).toBeVisible();
    await waitStream(page);
    const sent = (await streamRequests(page))[0];
    expect(JSON.stringify(sent)).toContain("Summarize this meeting");
    expect(JSON.stringify(sent)).toContain("Minutes/Done.md");
  });
});

test.describe("suggest title", () => {
  const MEETING = '```listen\n{"id":"lw_cccccccccccc","status":"completed","source":"mic","duration":15,"audio_url":"/api/voice/audio/rec_1.webm","participants":[],"dialogue":"[00:00 - 00:09] **Ana:** Shelf and rack dimensions for the new store"}\n```\n';

  test("quick note: hidden while empty, a 32px button beside the title once there is content; suggests, saves, Undo restores", async ({ page }) => {
    const { mock, errors } = await bootNotes(page);
    await create(page).click();
    await item(page, "Quick note").click();
    await expect(page.getByTestId("note-editor")).toBeVisible();
    await expect(page.getByTestId("suggest-title")).toHaveCount(0);
    await page.keyboard.type("Measure the shelves and racks in the store room");
    const btn = page.getByTestId("suggest-title");
    await expect(btn).toBeVisible();
    const bb = (await btn.boundingBox())!;
    expect(bb.width).toBeCloseTo(32, 0);
    expect(bb.height).toBeCloseTo(32, 0);
    const tb = (await page.getByRole("textbox", { name: "Title" }).boundingBox())!;
    expect(bb.x).toBeGreaterThan(tb.x + tb.width - 1);
    await shot(page, "fab-10-quick-note-suggest-title");
    await btn.click();
    await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Shelf and rack dimensions");
    expect(mock.titleSuggestions[0].content).toContain("Measure the shelves");
    await expect(page.getByTestId("toast")).toContainText("Title suggested");
    await expect(page.getByTestId("suggest-title")).toHaveCount(0);
    await expect(state(page)).toHaveAttribute("data-state", "saved", { timeout: 6000 });
    expect(mock.puts.some((p) => p.title === "Shelf and rack dimensions")).toBe(true);
    await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("");
    await expect(page.getByTestId("suggest-title")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("meeting note: the transcript is sent and the suggestion replaces the generated title", async ({ page }) => {
    const mock = new Mock();
    mock.notes["Minutes/Meet.md"] = { frontmatter: { title: "Untitled Meeting on 29 December 2026, 18:26", state: "published" }, content: MEETING, modified: new Date().toISOString() };
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "Minutes" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Untitled Meeting" }).first().getByRole("button").first().click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page.getByTestId("suggest-title")).toBeVisible();
    await page.getByTestId("suggest-title").click();
    await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Shelf and rack dimensions");
    expect(mock.titleSuggestions[0].content).toContain("```listen");
    expect(mock.titleSuggestions[0].content).toContain("Shelf and rack dimensions for the new store");
    await expect(page.getByTestId("suggest-title")).toHaveCount(0);
  });

  test("a title typed while the suggestion is in flight is kept", async ({ page }) => {
    const mock = new Mock();
    mock.suggestTitleDelay = 250;
    await bootNotes(page, mock);
    await create(page).click();
    await item(page, "Quick note").click();
    await page.keyboard.type("Measure the shelves and racks in the store room");
    await page.getByTestId("suggest-title").click();
    await page.getByRole("textbox", { name: "Title" }).fill("My manual title");
    await expect.poll(() => mock.titleSuggestions.length).toBe(1);
    await page.waitForTimeout(500);
    await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("My manual title");
    await expect(page.getByTestId("suggest-title")).toHaveCount(0);
  });

  test("only placeholder titles show the button: a real title hides it, clearing it brings it back, a reopened untitled quick note shows it", async ({ page }) => {
    const PROSE = "Measure the shelves and racks in the store room\n";
    const mock = new Mock();
    mock.notes["Minutes/Real.md"] = { frontmatter: { title: "Rudder stock scantlings", state: "published" }, content: PROSE, modified: new Date().toISOString() };
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "Minutes" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Rudder stock" }).first().getByRole("button").first().click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Rudder stock scantlings");
    await expect(page.getByTestId("suggest-title")).toHaveCount(0);
    await page.getByRole("textbox", { name: "Title" }).fill("");
    await expect(page.getByTestId("suggest-title")).toBeVisible();
  });

  test("a reopened untitled quick note shows the button", async ({ page }) => {
    const mock = new Mock();
    mock.notes["Inbox/Quick note 2026-12-29 18-26.md"] = { frontmatter: {}, content: "Measure the shelves and racks in the store room\n", modified: new Date().toISOString() };
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "Inbox" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Measure the shelves" }).first().getByRole("button").first().click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page.getByTestId("suggest-title")).toBeVisible();
  });
});
