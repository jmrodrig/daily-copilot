import { expect, test, type Page } from "@playwright/test";

import { Mock, localFileCalls } from "./fixtures";
import { bootNotes, bootTasks, calls, dialog, row, shot } from "./helpers";

/** Jose's Milestone 2 phone-testing feedback, round 2, items A–D (implementation_plan_phase-23-mobile-pwa-tasks.md §6). */

const DRAFT = "C7801/Design/Stability booklet.md";
const draftBody = (mock: Mock, body: string) => (mock.notes[DRAFT].content = body);
const editor = (page: Page) => page.locator("[data-testid=note-editor]:visible").locator(".ProseMirror");
const slashMenu = (page: Page) => page.getByTestId("slash-menu");

/** Opens the Stability booklet draft in the editor (Notes tab → Design → note). */
async function openDraft(page: Page, mock: Mock) {
  const out = await bootNotes(page, mock);
  await page.getByRole("treeitem").filter({ hasText: "C7801" }).first().getByRole("button").first().click();
  await page.getByRole("treeitem").filter({ hasText: "Design" }).first().getByRole("button").first().click();
  await page.getByRole("treeitem").filter({ hasText: "Stability booklet" }).first().getByRole("button").first().click();
  await expect(editor(page)).toBeVisible();
  return { ...out, ed: editor(page) };
}

async function openTask(page: Page, title: string | RegExp, name: string) {
  await row(page, title).locator("button").nth(1).click();
  const sheet = dialog(page, name);
  await expect(sheet.getByLabel("Title")).toBeVisible();
  return sheet;
}

/** A long-press with the mouse: down, hold past 450ms, up. */
async function hold(page: Page, at: { x: number; y: number }, ms = 650, moveBy = 0) {
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  if (moveBy) await page.mouse.move(at.x + moveBy, at.y, { steps: 4 });
  await page.waitForTimeout(ms);
  await page.mouse.up();
}
const centre = async (loc: ReturnType<Page["locator"]>) => {
  const b = (await loc.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

// ---- A) Create a task from a note --------------------------------------------------------------------------------------------------

test.describe("round 2 · A) create a task from a note", () => {
  test("typing / after a space opens the menu; Task opens the sheet linked to the note and its project, and the new task lands as a pill", async ({ page }) => {
    const mock = new Mock();
    draftBody(mock, "Plan the week.\n");
    const { ed, errors } = await openDraft(page, mock);
    await ed.locator("p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" /");
    const menu = slashMenu(page);
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("option")).toHaveCount(4);
    for (const label of ["Task", "Link task", "Link note", "Web link"]) await expect(menu.getByRole("option", { name: new RegExp(`^${label}`) })).toBeVisible();
    for (const o of await menu.getByRole("option").all()) expect((await o.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // Inside the visible screen, above the toolbar.
    const mb = (await menu.boundingBox())!;
    expect(mb.x).toBeGreaterThanOrEqual(0);
    expect(mb.x + mb.width).toBeLessThanOrEqual(390);
    expect(mb.y + mb.height).toBeLessThanOrEqual(844);
    await shot(page, "m2f2-a1-slash-menu");

    // Typing narrows it: "ta" keeps Task and Link task.
    await page.keyboard.type("ta");
    await expect(menu.getByRole("option")).toHaveCount(2);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await menu.getByRole("option", { name: /^Task/ }).click();
    // The "/" is gone, the editor kept the document and the sheet is open, pre-linked.
    await expect(ed).toContainText("Plan the week.");
    await expect(ed).not.toContainText("/");
    const sheet = dialog(page, "New task");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel("Title")).toHaveValue("");
    await expect(sheet.getByTestId("more-summary")).toContainText("Project: C7801");
    await expect(sheet.getByTestId("more-summary")).toContainText("Note linked");
    await sheet.getByRole("button", { name: /More fields/ }).click();
    await expect(sheet.getByTestId("more-fields")).toContainText("C7801/Design/Stability booklet.md");
    await sheet.getByLabel("Title").fill("Chase the stability booklet reviewer");
    await shot(page, "m2f2-a2-create-from-slash");
    await sheet.getByRole("button", { name: "Add task" }).click();

    const created = calls(mock, "POST", /^\/api\/tasks$/).at(-1)!.body as Record<string, unknown>;
    expect(created.note_path).toBe(DRAFT);
    expect(created.project_id).toBe(1);
    await expect(ed.locator(".reference-pill.task", { hasText: "Chase the stability booklet reviewer" })).toBeVisible();
    await page.getByTestId("references-toggle").click();
    await expect(page.getByRole("region", { name: "References" })).toContainText("Chase the stability booklet reviewer");
    await expect.poll(() => mock.puts.some((p) => /Chase the stability booklet reviewer\]\(\/tasks\/backlog\?taskId=\d+ "ref:task"\)/.test(String(p.content ?? ""))), { timeout: 6000 }).toBe(true);
    await shot(page, "m2f2-a3-created-pill");
    expect(localFileCalls(mock)).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test("URLs and folder paths never trigger the menu; Escape closes it; the keyboard picks Link task", async ({ page }) => {
    const mock = new Mock();
    draftBody(mock, "Start.\n");
    const { ed } = await openDraft(page, mock);
    await ed.locator("p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" see https://example.com/a and R5301/file and C7801/Design/x");
    await expect(slashMenu(page)).toHaveCount(0);
    // A real "/" after a space still works, Escape dismisses it, and it stays closed for that "/".
    await page.keyboard.type(" /");
    await expect(slashMenu(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(slashMenu(page)).toHaveCount(0);
    await page.keyboard.press("Backspace");
    await page.keyboard.type("/");
    await expect(slashMenu(page)).toBeVisible();
    // ArrowDown, Enter: Link task.
    await page.keyboard.press("ArrowDown");
    await expect(slashMenu(page).getByRole("option", { selected: true })).toContainText("Link task");
    await page.keyboard.press("Enter");
    const picker = page.getByRole("dialog", { name: "Reference a task" });
    await expect(picker).toBeVisible();
    await expect(ed).not.toHaveText(/ \/(\s|$)/);
    await picker.getByLabel("Find a task").fill("steel C7801");
    await picker.getByRole("button", { name: /Order the steel/ }).click();
    await expect(ed.locator(".reference-pill.task")).toContainText("Order the steel");
  });

  test("Link note and Web link from the menu open their pickers", async ({ page }) => {
    const mock = new Mock();
    draftBody(mock, "Start.\n");
    const { ed } = await openDraft(page, mock);
    await ed.locator("p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" /note");
    await slashMenu(page).getByRole("option", { name: /^Link note/ }).click();
    await expect(page.getByRole("dialog", { name: "Reference a note" })).toBeVisible();
    await page.keyboard.press("Escape");
    await ed.locator("p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" /web");
    await slashMenu(page).getByRole("option", { name: /^Web link/ }).click();
    await expect(page.getByRole("dialog", { name: "Web link" })).toBeVisible();
  });

  test("Attach → Create task sits above Reference task; selected text becomes the title and is replaced by the pill", async ({ page }) => {
    const mock = new Mock();
    draftBody(mock, "Order the long-lead bearings today.\n");
    const { ed } = await openDraft(page, mock);
    await ed.locator("p").first().click({ clickCount: 3 });
    await page.getByRole("toolbar", { name: "Formatting" }).waitFor();
    await page.getByRole("button", { name: "Attach" }).click();
    const items = page.getByRole("menu").getByRole("menuitem");
    const names = await items.allTextContents();
    expect(names.indexOf("Create task")).toBeGreaterThan(-1);
    expect(names.indexOf("Create task")).toBe(names.indexOf("Reference task") - 1);
    await shot(page, "m2f2-a4-attach-create-task");
    await page.getByRole("menuitem", { name: "Create task" }).click();
    const sheet = dialog(page, "New task");
    await expect(sheet.getByLabel("Title")).toHaveValue("Order the long-lead bearings today.");
    await sheet.getByRole("button", { name: "Add task" }).click();
    await expect(ed.locator(".reference-pill.task")).toContainText("Order the long-lead bearings today.");
    // The selection was replaced: the words are only in the pill now.
    await expect(ed.locator("p").first()).not.toHaveText(/^Order the long-lead bearings today\.\s*Order/);
    const sent = calls(mock, "POST", /^\/api\/tasks$/).at(-1)!.body as { title: string; note_path: string };
    expect(sent.title).toBe("Order the long-lead bearings today.");
    expect(sent.note_path).toBe(DRAFT);
  });

  test("References is read-only: no Link or New buttons (tasks are created with /task or Attach)", async ({ page }) => {
    const mock = new Mock();
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "C7801" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Design" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Rudder stock scantlings" }).first().getByRole("button").first().click();
    await page.getByTestId("references-toggle").click();
    const linked = page.getByRole("region", { name: "References" });
    await expect(linked).toBeVisible();
    await expect(linked.getByRole("button", { name: "Link", exact: true })).toHaveCount(0);
    await expect(linked.getByRole("button", { name: "New", exact: true })).toHaveCount(0);
    await shot(page, "m2f2-a5-linked-tasks-new");
  });
});

// ---- B) Long-press a task pill ------------------------------------------------------------------------------------------------------

const WITH_TASK = 'Needs [Order the steel](/tasks/backlog?taskId=12 "ref:task") first, and the path [Y:\\Drive\\plan.pdf](Y:\\Drive\\plan.pdf "ref:url") stays text.\n\nSecond paragraph stays.\n';

test.describe("round 2 · B) long-press opens the task in place", () => {
  test("in the draft editor a 450ms hold opens the task sheet over the note; the editor keeps its text; a title edit follows into the pill", async ({ page }) => {
    const mock = new Mock();
    draftBody(mock, WITH_TASK);
    const { ed, errors } = await openDraft(page, mock);
    const pill = ed.locator(".reference-pill.task");
    await expect(pill).toBeVisible();
    // A quick tap only selects the pill; nothing opens.
    await pill.click();
    await page.waitForTimeout(200);
    await expect(dialog(page, "Task 12")).toHaveCount(0);
    // Holding builds a visible cue, then opens.
    const at = await centre(pill);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await expect(pill).toHaveAttribute("data-pressing", "true");
    await shot(page, "m2f2-b1-pressing");
    await page.waitForTimeout(500);
    await page.mouse.up();
    const sheet = dialog(page, "Task 12");
    await expect(sheet).toBeVisible();
    await expect(page.locator("[data-testid=note-editor]")).toBeVisible();
    await shot(page, "m2f2-b2-task-open-in-place");
    // A title edit in the sheet follows into the pill.
    await sheet.getByLabel("Title").fill("Order the steel plates");
    await expect(ed.locator(".reference-pill.task .reference-pill-label")).toHaveText("Order the steel plates", { timeout: 6000 });
    await sheet.getByRole("button", { name: "Close task" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(ed).toContainText("Second paragraph stays.");
    // The inert path never opens anything and is still plain text.
    await expect(ed.locator(".inert-path")).toHaveText("Y:\\Drive\\plan.pdf");
    expect(await ed.locator(".inert-path").getAttribute("data-longpress")).toBeNull();
    expect(localFileCalls(mock)).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test("moving more than 10px or lifting early cancels the hold; the long-press swallows the trailing click", async ({ page }) => {
    const mock = new Mock();
    draftBody(mock, WITH_TASK);
    const { ed } = await openDraft(page, mock);
    const pill = ed.locator(".reference-pill.task");
    const at = await centre(pill);
    await hold(page, at, 700, 24);
    await expect(dialog(page, "Task 12")).toHaveCount(0);
    await hold(page, at, 200);
    await expect(dialog(page, "Task 12")).toHaveCount(0);
    await hold(page, at, 650);
    await expect(dialog(page, "Task 12")).toBeVisible();
  });

  test("in a published note a tap opens the task and so does a long-press (once)", async ({ page }) => {
    const mock = new Mock();
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "C7801" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Design" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Rudder stock scantlings" }).first().getByRole("button").first().click();
    const pill = page.getByTestId("note-body").locator(".reference-pill.task").first();
    await pill.scrollIntoViewIfNeeded();
    await pill.click();
    await expect(dialog(page, "Task 12")).toBeVisible();
    await dialog(page, "Task 12").getByRole("button", { name: "Close task" }).click();
    await expect(dialog(page, "Task 12")).toHaveCount(0);
    expect(await pill.evaluate((el) => getComputedStyle(el).userSelect)).toBe("none");
    await hold(page, await centre(pill), 650);
    await expect(dialog(page, "Task 12")).toBeVisible();
    // The trailing click did not open a second sheet or close this one.
    await page.waitForTimeout(300);
    await expect(page.getByRole("dialog", { name: "Task 12" })).toHaveCount(1);
  });
});

// ---- C) Post icon in the formatting bar ---------------------------------------------------------------------------------------------

test.describe("round 2 · C) the comment composer", () => {
  test("full-width composer: one resting line; unified toolbar with pinned Attach; Cancel / Post row; both collapse it", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Order the steel", "Task 12");
    const composer = sheet.getByTestId("compact-editor").last();
    const box = sheet.getByLabel("Add a comment");
    const post = sheet.getByRole("button", { name: "Post comment" });
    const cancel = sheet.getByRole("button", { name: "Cancel", exact: true });
    // At rest: one full-width line, no Send icon, no Cancel / Post.
    const cb = (await composer.boundingBox())!;
    const sb = (await sheet.boundingBox())!;
    expect(cb.width).toBeGreaterThan(sb.width - 36);
    expect(cb.height).toBeLessThanOrEqual(52);
    await expect(composer.getByTestId("resting-send")).toHaveCount(0);
    await expect(post).toHaveCount(0);
    await expect(cancel).toHaveCount(0);
    await shot(page, "m2f2-c1-composer-resting");
    await box.click();
    const bar = composer.getByRole("toolbar", { name: "Formatting" });
    await expect(bar).toBeVisible();
    await expect(composer.getByRole("button", { name: "Text style" })).toHaveCount(0);
    const names = await composer.getByTestId("editor-toolbar").getByRole("button").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    expect(names).toEqual(["Undo", "Redo", "Bold", "Italic", "Strikethrough", "Bullet list", "Numbered list", "Checklist", "Text colour", "Attach"]);
    // Attach is pinned right, outside the scrolling strip.
    await expect(bar.getByRole("button", { name: "Attach" })).toHaveCount(0);
    // Cancel (text) + brass-tinted Post, right-aligned under the box.
    await expect(post).toBeDisabled();
    const pb = (await post.boundingBox())!;
    expect(pb.x + pb.width).toBeGreaterThan(cb.x + cb.width - 16);
    expect(pb.height).toBeGreaterThanOrEqual(44);
    await box.pressSequentially("Plates ordered.");
    await expect(post).toBeEnabled();
    await shot(page, "m2f2-c2-composer-focused");
    // The Attach menu opens from its pinned place and sits on screen.
    await composer.getByRole("button", { name: "Attach" }).click();
    const menu = page.getByRole("dialog", { name: "Attach" });
    await expect(menu).toBeVisible();
    const m = (await menu.boundingBox())!;
    expect(m.x).toBeGreaterThanOrEqual(0);
    expect(m.x + m.width).toBeLessThanOrEqual(390);
    expect(m.y).toBeGreaterThanOrEqual(0);
    await shot(page, "m2f2-c3-composer-attach-menu");
    await composer.getByRole("button", { name: "Attach" }).click();
    await expect(menu).toHaveCount(0);
    // Cancel discards and collapses with no POST.
    await cancel.click();
    await expect(box).toHaveText("");
    await expect(composer.getByRole("toolbar")).toHaveCount(0);
    await expect(post).toHaveCount(0);
    await expect(cancel).toHaveCount(0);
    expect(calls(mock, "POST", /\/api\/tasks\/12\/comments/)).toHaveLength(0);
    // Post submits and collapses.
    await box.click();
    await box.pressSequentially("Plates ordered.");
    await post.click();
    await expect(sheet.getByTestId("comment")).toHaveCount(1);
    await expect(box).toHaveText("");
    await expect(post).toHaveCount(0);
    await expect(composer.getByRole("toolbar")).toHaveCount(0);
    expect(calls(mock, "POST", /\/api\/tasks\/12\/comments/).at(-1)!.body).toMatchObject({ text: "Plates ordered." });
    await expect(sheet.locator("form")).toHaveCount(0);
  });

  test("the edit-comment and status-change editors have no H either, and keep Attach; the description keeps its headings", async ({ page }) => {
    await bootTasks(page);
    const sheet = await openTask(page, "Book the class survey", "Task 14");
    await sheet.getByRole("region", { name: "Discussion" }).scrollIntoViewIfNeeded();
    await sheet.getByRole("button", { name: "Comment actions" }).last().click();
    await dialog(page, "Comment actions").getByRole("button", { name: "Edit comment" }).click();
    const edit = sheet.getByTestId("compact-editor").first();
    await expect(edit.getByRole("button", { name: "Text style" })).toHaveCount(0);
    await expect(edit.getByRole("button", { name: "Attach" })).toBeVisible();
    await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
    await sheet.getByRole("button", { name: /^Status:/ }).click();
    await dialog(page, "Move to").getByRole("option", { name: /Blocked/ }).click();
    const dlg = dialog(page, "Status change comment");
    await expect(dlg.getByRole("button", { name: "Text style" })).toHaveCount(0);
    await expect(dlg.getByRole("button", { name: "Attach" })).toBeVisible();
    await shot(page, "m2f2-c4-status-comment-no-h");
  });
});

// ---- D) Subtle Save / Cancel -------------------------------------------------------------------------------------------------------

test.describe("round 2 · D) compact Save and Cancel", () => {
  test("description and edit-comment actions are small, right-aligned, still 44px to tap; dirty Cancel still asks", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Book the class survey", "Task 14");
    await sheet.getByRole("button", { name: "Edit description" }).click();
    const desc = sheet.getByRole("textbox", { name: "Description" });
    const cancel = sheet.getByRole("button", { name: "Cancel", exact: true });
    const save = sheet.getByRole("button", { name: "Save", exact: true });
    const cb = (await cancel.boundingBox())!;
    const sv = (await save.boundingBox())!;
    const sheetBox = (await sheet.boundingBox())!;
    expect(cb.width).toBeLessThan(110);
    expect(sv.width).toBeLessThan(110);
    expect(cb.height).toBeGreaterThanOrEqual(44);
    expect(sv.height).toBeGreaterThanOrEqual(44);
    expect(sv.x + sv.width).toBeGreaterThan(sheetBox.x + sheetBox.width - 40);
    expect(cb.x).toBeGreaterThan(sheetBox.x + sheetBox.width / 2);
    // Save is a brass-tinted pill, not a solid block.
    const pillBg = await save.locator("span").evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(pillBg).toMatch(/rgba\(242, 181, 68, 0\.1\d*\)/);
    await shot(page, "m2f2-d1-description-actions");
    await desc.click();
    await desc.pressSequentially(" Extra.");
    await cancel.click();
    const ask = dialog(page, "Discard description changes?");
    await expect(ask).toBeVisible();
    await shot(page, "m2f2-d2-discard-confirm");
    await ask.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(ask).toHaveCount(0);
    await save.click();
    await expect.poll(() => calls(mock, "PATCH", /^\/api\/tasks\/14$/).length).toBeGreaterThan(0);

    await sheet.getByRole("region", { name: "Discussion" }).scrollIntoViewIfNeeded();
    await sheet.getByRole("button", { name: "Comment actions" }).last().click();
    await dialog(page, "Comment actions").getByRole("button", { name: "Edit comment" }).click();
    const editSave = sheet.getByRole("button", { name: "Save", exact: true });
    const eb = (await editSave.boundingBox())!;
    expect(eb.width).toBeLessThan(110);
    expect(eb.height).toBeGreaterThanOrEqual(44);
    await shot(page, "m2f2-d3-edit-comment-actions");
    // An emptied comment cannot be saved.
    await sheet.getByRole("textbox", { name: "Edit comment" }).fill("");
    await expect(editSave).toBeDisabled();
  });
});
