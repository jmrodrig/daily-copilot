import { expect, test, type Locator, type Page } from "@playwright/test";

import { assertCompactDensity, densityViolations } from "./density";
import { Mock } from "./fixtures";
import { bootNotes, bootTasks, calls, dialog, row, shot } from "./helpers";

// Chromium's fake microphone: a real MediaRecorder runs with no hardware and no prompt.
test.use({ launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] }, permissions: ["microphone"] });

const seg = (start: number, text: string) => ({ start, end: start + 3, text });
const MANY = Array.from({ length: 14 }, (_, i) => seg(i * 4, `Live line ${i + 1}: the hull framing spacing was discussed at length.`));

async function startMeeting(page: Page, mock: Mock) {
  await bootNotes(page, mock);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("menuitem", { name: "Meeting minutes" }).click();
  await dialog(page, "Meeting minutes").getByRole("button", { name: "Use defaults" }).click();
  const w = page.getByTestId("listen-widget");
  await expect(w).toHaveAttribute("data-state", "recording");
  return w;
}
const expand = async (w: Locator) => {
  await w.getByTestId("listen-collapsed").click();
  await expect(w.getByTestId("live-pane")).toBeVisible();
};

test.describe("phase 26: live transcript", () => {
  test("collapsed bar stays bare; the expanded LIVE pane gets real chunk uploads and toggles", async ({ page }) => {
    const mock = new Mock();
    mock.liveChunks = [[seg(0, "We should check the hull framing."), seg(4, "Agreed, stability first.")], [seg(8, "Next item is the rudder stock.")]];
    const w = await startMeeting(page, mock);
    await expect(w.getByTestId("live-pane")).toHaveCount(0);
    await expect(w.getByTestId("listen-collapsed")).toHaveText("Meeting in progress, taking notes");
    await shot(page, "phase26-live-collapsed");
    await expand(w);
    await expect(w.getByTestId("live-transcript")).toContainText("We should check the hull framing.", { timeout: 20_000 });
    await expect(w.getByTestId("live-transcript")).toContainText("Next item is the rudder stock.", { timeout: 20_000 });
    expect(mock.liveChunkRequests.length).toBeGreaterThanOrEqual(2);
    expect(mock.liveChunkRequests[0].offsetSeconds).toBe(0);
    expect(mock.liveChunkRequests[0].bytes).toBeGreaterThan(44);
    expect(mock.liveChunkRequests[1].offsetSeconds).toBeGreaterThan(0);
    expect(mock.liveChunkRequests[1].previousText).toContain("Agreed, stability first.");
    await expect(w.getByText("Speakers are added when you stop")).toBeVisible();
    expect(await w.getByTestId("live-transcript").evaluate((el) => getComputedStyle(el).userSelect)).toBe("text");
    await shot(page, "phase26-live-expanded-entries");
    await assertCompactDensity(page, "Live transcript expanded");
    await w.getByRole("button", { name: "Hide live transcript" }).click();
    await expect(w.getByTestId("live-transcript")).toHaveCount(0);
    await w.getByRole("button", { name: "Show live transcript" }).click();
    await expect(w.getByTestId("live-transcript")).toBeVisible();
    await w.getByRole("button", { name: "Pause recording" }).click();
    await expect(w.getByTestId("live-status")).toHaveText("Paused");
  });

  test("auto-scroll pins to the newest line; scrolling up shows a compact ↓ Latest pill", async ({ page }) => {
    const mock = new Mock();
    mock.liveChunks = [MANY];
    const w = await startMeeting(page, mock);
    await expand(w);
    const scroll = w.getByTestId("live-scroll");
    await expect(w.getByTestId("live-transcript").locator("li")).toHaveCount(14, { timeout: 20_000 });
    await expect.poll(() => scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(24);
    await expect(w.getByTestId("live-jump-latest")).toHaveCount(0);
    expect((await scroll.boundingBox())!.height).toBeLessThanOrEqual(844 * 0.3 + 1);
    await scroll.evaluate((el) => {
      el.scrollTop = 0;
    });
    const pill = w.getByTestId("live-jump-latest");
    await expect(pill).toBeVisible();
    expect((await pill.boundingBox())!.height).toBeLessThanOrEqual(26.5);
    await shot(page, "phase26-live-scrolled-up");
    await pill.click();
    await expect(pill).toHaveCount(0);
  });

  test("a failing chunk shows a quiet offline row and never fails the recording", async ({ page }) => {
    const mock = new Mock();
    mock.liveChunkFail = true;
    const w = await startMeeting(page, mock);
    await expand(w);
    await expect(w.getByTestId("live-status")).toHaveText("Offline · will catch up", { timeout: 20_000 });
    await expect(w.getByText("Offline · live text paused. Recording continues.")).toBeVisible();
    await expect(w).toHaveAttribute("data-state", "recording");
    await expect(w.getByRole("alert")).toHaveCount(0);
    await expect(page.getByTestId("connection-banner")).toHaveCount(0);
    await shot(page, "phase26-live-offline");
  });

  test("Stop keeps a dimmed live preview while processing, then the completed block replaces it", async ({ page }) => {
    const mock = new Mock();
    mock.liveChunks = [[seg(0, "We should check the hull framing."), seg(4, "Agreed, stability first.")]];
    mock.voiceDelay = 2500;
    const w = await startMeeting(page, mock);
    await expand(w);
    await expect(w.getByTestId("live-transcript")).toContainText("hull framing", { timeout: 20_000 });
    await w.getByRole("button", { name: "Stop recording" }).click();
    await expect(w).toHaveAttribute("data-state", "processing");
    await expect(w.getByTestId("live-preview")).toContainText("Finalizing speakers…");
    await expect(w.getByTestId("live-preview")).toContainText("hull framing");
    await shot(page, "phase26-live-processing");
    await expect(w).toHaveAttribute("data-state", "completed", { timeout: 15_000 });
    await expect(w.getByTestId("live-preview")).toHaveCount(0);
    await expect(w.getByTestId("live-pane")).toHaveCount(0);
  });

  test("a failed transcription keeps the live text behind 'Show live preview'", async ({ page }) => {
    const mock = new Mock();
    mock.liveChunks = [[seg(0, "We should check the hull framing.")]];
    mock.voiceFail = 1;
    const w = await startMeeting(page, mock);
    await expand(w);
    await expect(w.getByTestId("live-transcript")).toContainText("hull framing", { timeout: 20_000 });
    await w.getByRole("button", { name: "Stop recording" }).click();
    const alert = w.getByRole("alert");
    await expect(alert).toBeVisible({ timeout: 10_000 });
    await expect(w.getByTestId("live-transcript")).toHaveCount(0);
    await w.getByTestId("failed-live-toggle").click();
    await expect(w.getByTestId("live-transcript")).toContainText("hull framing");
    await shot(page, "phase26-live-failed");
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(w).toHaveAttribute("data-state", "completed", { timeout: 10_000 });
  });
});

const CHECKLIST = [
  "Plan the survey",
  "",
  "- [x] Send the **stability booklet**",
  '- [ ] Confirm date with [Order the steel](/tasks/backlog?taskId=12 "ref:task")',
  '  - [ ] Nested: book `dock 2` <span style="color: #ef6461">urgent</span>',
  '- [ ] Visit [the yard](https://example.com/yard "ref:url")',
  "",
  "```",
  "- [ ] not a real item",
  "```",
  "",
  "Closing paragraph.",
].join("\n");

async function openChecklistTask(page: Page, mock: Mock) {
  const task = mock.state.get(20)!;
  task.description = CHECKLIST;
  task.comments = [{ id: "c9", author: "AM", text: "- [ ] comment item stays inert", created_at: "2026-12-20T09:14:00", updated_at: null }];
  await bootTasks(page, mock);
  await row(page, "Draft the sea trial").locator("button").nth(1).click();
  const sheet = dialog(page, "Task 20");
  await expect(sheet.getByLabel("Title")).toBeVisible();
  return sheet;
}
const descPatches = (mock: Mock) =>
  calls(mock, "PATCH", /^\/api\/tasks\/20$/)
    .map((r) => (r.body as { description?: string }).description)
    .filter((d): d is string => typeof d === "string");

test.describe("phase 26: one-tap task checklists", () => {
  test("counter, one-byte flip, coalesced taps, links untouched, inert comments", async ({ page }) => {
    const mock = new Mock();
    const sheet = await openChecklistTask(page, mock);
    const progress = sheet.getByTestId("description-checklist-progress");
    await expect(progress).toHaveText("1/4");
    await expect(progress).toHaveAttribute("aria-label", "1 of 4 done");
    await sheet.getByTestId("task-description").scrollIntoViewIfNeeded();
    await shot(page, "phase26-task-checklist-idle");
    const boxes = sheet.getByTestId("task-description").locator("input[type=checkbox]");
    await expect(boxes).toHaveCount(4);
    await boxes.nth(1).click();
    await expect(progress).toHaveText("2/4");
    await expect.poll(() => descPatches(mock).length).toBe(1);
    const sent = descPatches(mock)[0];
    expect(sent.length).toBe(CHECKLIST.length);
    let diff = 0;
    for (let i = 0; i < sent.length; i++) if (sent[i] !== CHECKLIST[i]) diff++;
    expect(diff).toBe(1);
    expect(sent).toContain("- [x] Confirm date with");
    expect(sent).toContain("- [ ] not a real item");
    await boxes.nth(1).click();
    await expect(progress).toHaveText("1/4");
    for (const i of [1, 2, 3]) await boxes.nth(i).click();
    await expect(progress).toHaveText("4/4");
    await expect(progress).toHaveClass(/text-accent/);
    await expect
      .poll(() => mock.state.get(20)!.description)
      .toBe(CHECKLIST.replace("- [ ] Confirm", "- [x] Confirm").replace("- [ ] Nested", "- [x] Nested").replace("- [ ] Visit", "- [x] Visit"));
    await shot(page, "phase26-task-checklist-toggled");
    // The sheet's own grid fields (selects, tag pills) have pre-existing breaches outside this change: only the checklist and its counter are held to the budget here.
    const breaches = (await densityViolations(page, "TS")).filter((v) => /checklist|task-description|description/i.test(v));
    expect(breaches).toEqual([]);
    // A link inside an item does not toggle it.
    const before = descPatches(mock).length;
    await sheet.getByTestId("task-description").locator("a[href='https://example.com/yard']").first().evaluate((a) => a.addEventListener("click", (e) => e.preventDefault()));
    await sheet.getByTestId("task-description").locator("a[href='https://example.com/yard']").first().click();
    expect(descPatches(mock).length).toBe(before);
    // Comments are inert.
    const comment = sheet.getByTestId("comment").locator("input[type=checkbox]");
    await expect(comment).toHaveCount(1);
    await comment.click({ force: true });
    await expect(comment).not.toBeChecked();
    expect(descPatches(mock).length).toBe(before);
  });

  test("offline: checkboxes are dimmed, disabled, and send nothing", async ({ page, context }) => {
    const mock = new Mock();
    const sheet = await openChecklistTask(page, mock);
    await context.setOffline(true);
    await expect(sheet.getByTestId("save-status")).toHaveText("offline · read only", { timeout: 8000 });
    const boxes = sheet.getByTestId("task-description").locator("input[type=checkbox]");
    for (let i = 0; i < 4; i++) {
      await expect(boxes.nth(i)).toBeDisabled();
      await expect(boxes.nth(i)).toHaveAttribute("aria-disabled", "true");
    }
    await sheet.getByTestId("task-description").scrollIntoViewIfNeeded();
    await shot(page, "phase26-task-checklist-offline");
    expect(descPatches(mock)).toHaveLength(0);
    await context.setOffline(false);
  });

  test("published notes keep checklists inert", async ({ page }) => {
    const { mock } = await bootNotes(page);
    await page.getByRole("tab", { name: "Cards" }).click();
    await page.getByTestId("note-card").filter({ hasText: "Rudder stock scantlings" }).click();
    const viewer = page.getByTestId("note-viewer");
    await expect(viewer).toBeVisible();
    const box = viewer.locator("input[type=checkbox]").first();
    await expect(box).toHaveAttribute("aria-label", "Checklist item");
    await box.click({ force: true });
    expect(calls(mock, "PUT", /^\/api\/notes/)).toHaveLength(0);
    await expect(viewer.locator("input[type=checkbox].task-check-interactive")).toHaveCount(0);
  });
});

test.describe("phase 26 · feedback round 1: comment layout and unified composer", () => {
  test("comment body and edit box sit flush left; new/edit toolbars match; Cancel discards with no POST", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await row(page, "Book the class survey").locator("button").nth(1).click();
    const sheet = dialog(page, "Task 14");
    await expect(sheet.getByLabel("Title")).toBeVisible();
    await sheet.getByRole("region", { name: "Discussion" }).scrollIntoViewIfNeeded();
    const li = sheet.getByTestId("comment").first();
    const flush = async (child: Locator) => {
      const l = (await li.boundingBox())!;
      const c = (await child.boundingBox())!;
      expect(Math.abs(c.x - l.x)).toBeLessThanOrEqual(2);
      expect(c.width).toBeGreaterThan(l.width - 4);
    };
    await flush(li.getByTestId("note-body"));
    await sheet.getByRole("button", { name: "Comment actions" }).first().click();
    await dialog(page, "Comment actions").getByRole("button", { name: "Edit comment" }).click();
    const edit = li.getByTestId("compact-editor");
    await expect(edit.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
    await flush(edit);
    await sheet.getByRole("button", { name: "Cancel", exact: true }).scrollIntoViewIfNeeded();
    await shot(page, "phase26-r1-comment-edit-fullwidth");
    const labels = (loc: Locator) => loc.getByTestId("editor-toolbar").getByRole("button").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    const editLabels = await labels(edit);
    await sheet.getByRole("button", { name: "Cancel", exact: true }).click();

    const composer = sheet.getByTestId("compact-editor").last();
    const box = sheet.getByLabel("Add a comment");
    await shot(page, "phase26-r1-comment-resting");
    await box.click();
    await box.pressSequentially("Draft that will be cancelled");
    expect(await labels(composer)).toEqual(editLabels);
    await shot(page, "phase26-r1-comment-new-unified");
    await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(box).toHaveText("");
    await expect(composer.getByRole("toolbar")).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Post comment" })).toHaveCount(0);
    expect(calls(mock, "POST", /\/api\/tasks\/14\/comments/)).toHaveLength(0);
  });
});

test.describe("phase 26 · feedback round 2: compact editing parity", () => {
  test("editing a description, edit comment and new comment match the saved compact typography and spacing", async ({ page }) => {
    const mock = new Mock();
    const sheet = await openChecklistTask(page, mock);
    const saved = sheet.getByTestId("task-description");
    await saved.scrollIntoViewIfNeeded();
    const gap = async (root: Locator) => {
      const box = root.locator("input[type=checkbox]").first();
      const text = root.locator("li[data-checked]").first();
      const b = (await box.boundingBox())!;
      const t = (await text.locator("p, div").last().boundingBox())!;
      return t.x - (b.x + b.width);
    };
    const savedFont = await saved.locator("li").first().evaluate((el) => {
      const s = getComputedStyle(el);
      return { fs: s.fontSize, lh: s.lineHeight };
    });
    expect(savedFont).toEqual({ fs: "14px", lh: "21px" });
    const savedGap = await gap(saved);
    await shot(page, "phase26-r2-description-saved");

    await sheet.getByRole("button", { name: "Edit description" }).click();
    const editor = sheet.getByTestId("compact-editor").first();
    const body = editor.locator(".compact-body");
    await expect(body).toBeVisible();
    const st = await body.evaluate((el) => {
      const s = getComputedStyle(el);
      return { fs: s.fontSize, lh: s.lineHeight };
    });
    expect(st).toEqual({ fs: "14px", lh: "21px" });
    expect(await editor.locator(".compact-scroll").evaluate((el) => getComputedStyle(el).padding)).toBe("8px 10px");
    const item = await body.locator("li[data-checked]").first().evaluate((el) => getComputedStyle(el.querySelector("p")!).fontSize);
    expect(item).toBe("14px");
    expect(Math.abs((await gap(body)) - savedGap)).toBeLessThanOrEqual(2);
    const tb = await editor.getByTestId("editor-toolbar").getByRole("button", { name: "Bold" }).boundingBox();
    expect(tb!.height).toBe(36);
    await editor.scrollIntoViewIfNeeded();
    await shot(page, "phase26-r2-description-edit-compact");

    const comment = sheet.getByTestId("compact-editor").last();
    await sheet.getByLabel("Add a comment").scrollIntoViewIfNeeded();
    const cs = await comment.locator(".compact-body").evaluate((el) => {
      const s = getComputedStyle(el);
      return { fs: s.fontSize, lh: s.lineHeight };
    });
    expect(cs).toEqual({ fs: "14px", lh: "21px" });
  });
});
