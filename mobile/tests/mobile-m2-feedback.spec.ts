import { expect, test, type Locator, type Page } from "@playwright/test";

import { matchesKeywords, matchesSearch } from "../src/lib/tasksApi";
import { NO_FILTERS, prefillTaskFromFilters, type ViewFilters } from "../src/lib/views";
import type { Person, Space, TaskItem } from "../src/lib/types";
import { Mock, localFileCalls, mockApi } from "./fixtures";
import { bootNotes, bootTasks, calls, dialog, nav, row, rows, shot, shotBoard } from "./helpers";
import { FIELDS_1, FLOW, PEOPLE } from "./seed";

/** Jose's Milestone 2 phone-testing feedback, items A–F (implementation_plan_phase-23-mobile-pwa-tasks.md §5). */

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const SPACE = { id: 1, name: "Naval Architecture", status_colors: {}, status_flow: FLOW, custom_fields_schema: FIELDS_1 } as unknown as Space;
const ME = PEOPLE[0] as unknown as Person;
const filters = (patch: Partial<ViewFilters> = {}): ViewFilters => ({ ...NO_FILTERS, ...patch });
const patches = (mock: Mock, id: number) => calls(mock, "PATCH", new RegExp(`^/api/tasks/${id}$`)).map((r) => r.body as Record<string, unknown>);

async function openTask(page: Page, title: string | RegExp, name: string) {
  await row(page, title).locator("button").nth(1).click();
  const sheet = dialog(page, name);
  await expect(sheet.getByLabel("Title")).toBeVisible();
  return sheet;
}

/** Dispatches a paste of plain text into the editor (the way the notes tests do). */
const paste = (page: Page, box: Locator, text: string) =>
  box.evaluate((el, t) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", t);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);

// ---- Pure helpers ------------------------------------------------------------------------------------------------------------

test.describe("helpers", () => {
  test("matchesKeywords: every word, any order, any case; # stripped only when asked", () => {
    expect(matchesKeywords("Order the steel #12 C7801 In progress", "C7801 steel")).toBe(true);
    expect(matchesKeywords("Order the steel #12 C7801 In progress", "steel   c7801")).toBe(true);
    expect(matchesKeywords("keel plate rules", "rules keel plate")).toBe(true);
    expect(matchesKeywords("keel plate rules", "keel hull")).toBe(false);
    expect(matchesKeywords("anything", "   ")).toBe(true);
    expect(matchesKeywords("tag survey", "#survey")).toBe(false);
    expect(matchesKeywords("tag survey", "#survey", true)).toBe(true);
  });

  test("matchesSearch: title, project, status, assignee and tag words in any order", () => {
    const t = { id: 14, title: "Book the class survey", project_code: "C7801", status: "todo", assignees: ["Tom Baker"], assignee: "Tom Baker", tags: ["survey", "hull"], custom_fields: { class: "Cat A" } } as unknown as TaskItem;
    expect(matchesSearch(t, "survey C7801", [])).toBe(true);
    expect(matchesSearch(t, "#hull tom book", [])).toBe(true);
    expect(matchesSearch(t, "hull nothing", [])).toBe(false);
  });

  test("prefillTaskFromFilters: project, assignees, status, priority, tag, milestone, space fields and dates from the filters", () => {
    const plain = prefillTaskFromFilters(filters(), { space: SPACE, me: ME });
    expect(plain).toMatchObject({ project_id: null, assignees: ["Jose Rodrigues"], status: "todo", priority: "normal", tags: [], is_milestone: false, custom_fields: {}, start_date: null, deadline: null });
    const full = prefillTaskFromFilters(
      filters({
        project_id: [2],
        assignee: ["Tom Baker", "AM"],
        status: ["in_progress"],
        priority: ["urgent"],
        tag: "hull",
        is_milestone: true,
        custom_fields: { class: "Cat B", hours: "12.5", approved: "true", reviewer: "Ines Duarte", checked: "2026-12-30", drawing: "*", nope: "x" },
        is_gantt_task: true,
        gantt_color_by: "class",
      }),
      { space: SPACE, me: ME },
    );
    expect(full).toMatchObject({ project_id: 2, assignees: ["Tom Baker", "AM"], status: "in_progress", priority: "urgent", tags: ["hull"], is_milestone: true });
    expect(full.custom_fields).toEqual({ class: "Cat B", hours: 12.5, approved: true, reviewer: "Ines Duarte", checked: "2026-12-30" });
    // Never Gantt.
    expect(Object.keys(full)).not.toContain("is_gantt_task");
    expect(Object.keys(full)).not.toContain("gantt_color_by");
    // Unassigned-only means nobody; two projects mean none; a Board column wins over the status filter; archived is never a default.
    expect(prefillTaskFromFilters(filters({ assignee: [""] }), { space: SPACE, me: ME }).assignees).toEqual([]);
    expect(prefillTaskFromFilters(filters({ project_id: [1, 2] }), { space: SPACE, me: ME }).project_id).toBeNull();
    expect(prefillTaskFromFilters(filters({ status: ["done"] }), { space: SPACE, me: ME, lockedStatus: "in_review" }).status).toBe("in_review");
    expect(prefillTaskFromFilters(filters({ status: ["archived"] }), { space: SPACE, me: ME }).status).toBe("todo");
    // Dates: bounds become dates, and the start is never after the due date.
    expect(prefillTaskFromFilters(filters({ due_before: "2026-12-20", start_after: "2026-12-25" }), { space: SPACE, me: ME })).toMatchObject({ deadline: "2026-12-20", start_date: "2026-12-20" });
    expect(prefillTaskFromFilters(filters({ due_after: "2027-01-10" }), { space: SPACE, me: ME })).toMatchObject({ deadline: "2027-01-10", start_date: null });
  });
});

// ---- A) Rich text for descriptions and comments --------------------------------------------------------------------------------

test.describe("A) rich text editing", () => {
  test("the description is a CompactRichEditor: toolbar in the card, bold, a task pill, a photo, and the markdown is what the desktop reads", async ({ page }) => {
    const { mock, errors } = await bootTasks(page);
    const sheet = await openTask(page, "Draft the sea trial", "Task 20");
    await sheet.getByRole("button", { name: "Edit description" }).click();
    const box = sheet.getByRole("textbox", { name: "Description" });
    const card = sheet.getByTestId("compact-editor");
    await expect(box).toBeFocused();
    await expect(card.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
    // The editor card is a compact one: not the note editor's 40vh.
    const h = (await box.boundingBox())!.height;
    expect(h).toBeGreaterThanOrEqual(100);
    expect(h).toBeLessThan(844 * 0.4);
    expect(await box.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");

    await box.pressSequentially("Sea trial plan: ");
    await card.getByRole("button", { name: "Bold" }).click();
    await box.pressSequentially("fuel first");
    await card.getByRole("button", { name: "Bold" }).click();
    await box.pressSequentially(" then ");
    // Attach → Reference task: the popover floats above the sheet and stays on screen.
    await card.getByRole("button", { name: "Attach" }).click();
    await page.getByRole("menuitem", { name: "Reference task" }).click();
    const picker = page.getByRole("dialog", { name: "Reference a task" });
    await picker.getByLabel("Find a task").fill("steel C7801");
    const pb = (await picker.boundingBox())!;
    expect(pb.x).toBeGreaterThanOrEqual(0);
    expect(pb.y).toBeGreaterThanOrEqual(0);
    expect(pb.x + pb.width).toBeLessThanOrEqual(390);
    expect(pb.y + pb.height).toBeLessThanOrEqual(844);
    await shot(page, "m2f-a1-description-ref-picker");
    await picker.getByRole("button", { name: /Order the steel/ }).click();
    await expect(box.locator(".reference-pill.task")).toContainText("Order the steel");

    // A photo from the gallery becomes a chip, then the picture.
    await card.getByTestId("gallery-input").setInputFiles({ name: "hull.png", mimeType: "image/png", buffer: PNG });
    await expect(box.locator("img:not(.ProseMirror-separator)")).toHaveCount(1);
    await shot(page, "m2f-a1-description-editor");
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    const saved = String(patches(mock, 20).at(-1)!.description);
    expect(saved).toContain("**fuel first**");
    expect(saved).toContain('[Order the steel](/tasks/backlog?taskId=12 "ref:task")');
    expect(saved).toContain("/api/notes/image/uploaded.svg?space_id=1");
    await expect(sheet.getByTestId("task-description").locator(".reference-pill.task")).toBeVisible();
    expect(localFileCalls(mock)).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test("a description round-trips desktop content it does not edit: a table, a coloured span and a server path", async ({ page }) => {
    const mock = new Mock();
    const description = '| A | B |\n| --- | --- |\n| 1 | 2 |\n\nSee <span style="color: #ef6461">red</span> and `Y:\\Specs\\steel.pdf`.';
    mock.state.get(13)!.description = description;
    await bootTasks(page, mock);
    const sheet = await openTask(page, "Confirm rudder bearing", "Task 13");
    await sheet.getByRole("button", { name: "Edit description" }).click();
    const box = sheet.getByRole("textbox", { name: "Description" });
    await expect(box.locator("table")).toHaveCount(1);
    await box.press("Control+End");
    await box.pressSequentially(" Done.");
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    const saved = String(patches(mock, 13).at(-1)!.description);
    expect(saved, saved).toMatch(/\|\s*A\s*\|\s*B\s*\|/);
    expect(saved).toContain('<span style="color: #ef6461">red</span>');
    expect(saved).toContain("Y:\\Specs\\steel.pdf");
    expect(saved).toContain("Done.");
  });

  test("the new-comment composer rests as one line, shows its toolbar on focus, turns a pasted web link into a pill, posts and clears; it is not inside a form", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Order the steel", "Task 12");
    const box = sheet.getByLabel("Add a comment");
    const composer = sheet.getByTestId("compact-editor").last();
    await expect(composer.getByRole("toolbar")).toHaveCount(0);
    const rest = (await composer.boundingBox())!.height;
    expect(rest).toBeLessThanOrEqual(52);
    expect(rest).toBeGreaterThanOrEqual(44);
    await expect(composer.getByTestId("resting-send")).toHaveCount(0);
    await shot(page, "m2f-a2-composer-resting");
    await box.click();
    await expect(composer.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
    await box.pressSequentially("Ordered, see ");
    await paste(page, box, "https://example.com/plates");
    await expect(box.locator(".reference-pill.url")).toContainText("Steel supplier — plates");
    await shot(page, "m2f-a2-composer-focused");
    await sheet.getByRole("button", { name: "Post comment" }).click();
    await expect(sheet.getByTestId("comment")).toHaveCount(1);
    await expect(box).toHaveText("");
    // Post returns the composer to its resting one line without an extra blur.
    await expect(composer.getByRole("toolbar")).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Post comment" })).toHaveCount(0);
    expect((await composer.boundingBox())!.height).toBeLessThanOrEqual(52);
    const sent = calls(mock, "POST", /\/api\/tasks\/12\/comments/).at(-1)!.body as { text: string };
    expect(sent.text).toContain('(https://example.com/plates "ref:url")');
    await expect(sheet.getByTestId("comment").locator(".reference-pill.url")).toBeVisible();
    await expect(sheet.locator("form")).toHaveCount(0);
  });

  test("edit comment is a rich editor too; a bold edit is what is saved", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Book the class survey", "Task 14");
    await sheet.getByRole("region", { name: "Discussion" }).scrollIntoViewIfNeeded();
    await sheet.getByRole("button", { name: "Comment actions" }).last().click();
    await dialog(page, "Comment actions").getByRole("button", { name: "Edit comment" }).click();
    const box = sheet.getByRole("textbox", { name: "Edit comment" });
    await expect(sheet.getByTestId("compact-editor").getByRole("toolbar", { name: "Formatting" }).first()).toBeVisible();
    await box.press("Control+End");
    await box.pressSequentially(" Confirmed ");
    await sheet.getByTestId("compact-editor").first().getByRole("button", { name: "Bold" }).click();
    await box.pressSequentially("Monday");
    await shot(page, "m2f-a3-edit-comment");
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    await expect(sheet.getByTestId("comment").last()).toContainText("Confirmed Monday");
    const edit = calls(mock, "PATCH", /\/api\/tasks\/14\/comments\/c2/).at(-1)!.body as { text: string };
    expect(edit.text).toContain("**Monday**");
  });

  test("the status-change comment is a rich editor: Move & comment posts its markdown", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Book the class survey", "Task 14");
    await sheet.getByRole("button", { name: /^Status:/ }).click();
    await dialog(page, "Move to").getByRole("option", { name: /Blocked/ }).click();
    const dlg = dialog(page, "Status change comment");
    const box = dlg.getByLabel("Comment");
    await expect(box).toBeFocused();
    await expect(dlg.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Move & comment" })).toBeDisabled();
    await box.pressSequentially("Waiting on ");
    await dlg.getByRole("button", { name: "Bold" }).click();
    await box.pressSequentially("surveyor");
    await shot(page, "m2f-a4-status-comment");
    await dlg.getByRole("button", { name: "Move & comment" }).click();
    await expect(dlg).toHaveCount(0);
    const posted = calls(mock, "POST", /\/api\/tasks\/14\/comments/).at(-1)!.body as { text: string };
    expect(posted.text).toBe("Status: To do → Blocked\n\nWaiting on **surveyor**");
  });

  test("the status-change comment's popover (Attach) opens fully on screen with the keyboard up", async ({ page }) => {
    await bootTasks(page, new Mock(), { mode: "board" });
    const card = page.getByTestId("kanban-card").filter({ hasText: "Book the class survey" });
    await card.getByRole("button", { name: /^Move/ }).click();
    await dialog(page, "Move to").getByRole("option", { name: /Blocked/ }).click();
    await page.setViewportSize({ width: 390, height: 560 });
    const dlg = dialog(page, "Status change comment");
    await dlg.getByRole("button", { name: "Attach" }).click();
    const menu = page.getByRole("dialog", { name: "Attach" });
    const b = (await menu.boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.y + b.height).toBeLessThanOrEqual(560);
    await shot(page, "m2f-a4b-status-comment-attach-keyboard");
  });

  test("tapping a picture in a description or comment opens it full screen", async ({ page }) => {
    const mock = new Mock();
    mock.state.get(13)!.description = "Plan: ![Rudder section](/api/notes/image/rudder.svg?space_id=1)";
    await bootTasks(page, mock);
    const sheet = await openTask(page, "Confirm rudder bearing", "Task 13");
    await sheet.getByRole("button", { name: "Open image: Rudder section" }).click();
    await expect(page.getByRole("dialog", { name: /Image: Rudder section/ })).toBeVisible();
    await shot(page, "m2f-a5-description-lightbox");
    await page.getByRole("button", { name: "Close image" }).click();
    await expect(page.getByRole("dialog", { name: /Image/ })).toHaveCount(0);
    await expect(sheet).toBeVisible();
  });

  test("offline: the composer stops taking text", async ({ page, context }) => {
    await bootTasks(page);
    const sheet = await openTask(page, "Draft the sea trial", "Task 20");
    await context.setOffline(true);
    await expect(sheet.getByTestId("save-status")).toHaveText("offline · read only", { timeout: 8000 });
    await expect(sheet.getByLabel("Add a comment")).toBeDisabled();
    await expect(sheet.getByLabel("Add a comment")).toHaveAttribute("contenteditable", "false");
    await context.setOffline(false);
  });
});

// ---- B) The Move ▾ button ------------------------------------------------------------------------------------------------------

test.describe("B) Move ▾", () => {
  test("on every card the button sits inside the card border, is 44px+ and never overlaps the title; the status list has breathing room", async ({ page }) => {
    await bootTasks(page, new Mock(), { mode: "board" });
    for (const [tab, id] of [[/^To do/, "todo"], [/^Blocked/, "blocked"], [/^In progress/, "in_progress"], [/^In review/, "in_review"]] as const) {
      await page.getByRole("tab", { name: tab }).click();
      await page.waitForTimeout(450);
      const cards = page.getByTestId(`column-${id}`).getByTestId("kanban-card");
      expect(await cards.count()).toBeGreaterThan(0);
      for (const card of await cards.all()) {
        const cb = (await card.boundingBox())!;
        const move = card.getByRole("button", { name: /^Move/ });
        const pill = (await move.locator("span").first().boundingBox())!;
        const mb = (await move.boundingBox())!;
        expect(mb.x + mb.width).toBeLessThanOrEqual(cb.x + cb.width);
        expect(pill.x + pill.width).toBeLessThanOrEqual(cb.x + cb.width - 8);
        expect(mb.width).toBeGreaterThanOrEqual(44);
        expect(mb.height).toBeGreaterThanOrEqual(44);
        // The title's text area (its box less the 84px reserved for Move) ends before the pill starts.
        const titleEnd = await card.getByRole("button", { name: /^Open/ }).locator("span").first().evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.right - parseFloat(getComputedStyle(el).paddingRight);
        });
        expect(titleEnd).toBeLessThanOrEqual(pill.x);
      }
    }
    await page.getByRole("tab", { name: /^Blocked/ }).click();
    await shotBoard(page, "m2f-b1-rich-card-move");
    const bottom = page.getByTestId("kanban-card").filter({ hasText: "Review structural calculations" });
    await bottom.getByRole("button", { name: /^Move/ }).click();
    const sheet = dialog(page, "Move to");
    const options = await sheet.getByRole("option").all();
    const last = (await options.at(-1)!.boundingBox())!;
    const list = (await sheet.getByRole("listbox").boundingBox())!;
    expect(list.y + list.height - (last.y + last.height)).toBeGreaterThanOrEqual(6);
    for (const o of options) expect((await o.boundingBox())!.height).toBeGreaterThanOrEqual(52);
    await shot(page, "m2f-b2-move-sheet");
  });

  test("at 360px the pill is still inside the card", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await bootTasks(page, new Mock(), { mode: "board" });
    await page.getByRole("tab", { name: /^Blocked/ }).click();
    await page.waitForTimeout(450);
    const card = page.getByTestId("kanban-card").filter({ hasText: "Review structural calculations" });
    const cb = (await card.boundingBox())!;
    const pill = (await card.getByRole("button", { name: /^Move/ }).locator("span").first().boundingBox())!;
    expect(pill.x + pill.width).toBeLessThanOrEqual(cb.x + cb.width - 8);
    await shotBoard(page, "m2f-b3-rich-card-360");
  });
});

// ---- C) Creating a task ------------------------------------------------------------------------------------------------------------

/** Applies filters through the + Filters sheet, as a user would. */
async function applyFilters(page: Page, run: (sheet: Locator) => Promise<void>) {
  await page.getByRole("button", { name: /\+ Filters/ }).click();
  const sheet = dialog(page, "Filters");
  await run(sheet);
  await sheet.getByRole("button", { name: /^Apply/ }).click();
  await expect(sheet).toHaveCount(0);
}

test.describe("C) New task", () => {
  test("list: the sheet starts from the view's filters (priority, status, tag, milestone, assignee, space fields), collapsed under More fields", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await applyFilters(page, async (f) => {
      await f.getByRole("button", { name: "Reset" }).click();
      await f.getByRole("button", { name: "High", exact: true }).click();
      await f.getByRole("button", { name: "In progress", exact: true }).click();
      await f.getByRole("textbox", { name: "Tag" }).fill("survey");
      await f.getByRole("radiogroup", { name: "Milestone" }).getByRole("radio", { name: "Yes" }).click();
      await f.getByRole("group", { name: "Class" }).getByRole("button", { name: "Cat A" }).click();
      await f.getByLabel("Reviewer").selectOption("Ines Duarte");
      await f.getByRole("group", { name: "Assignees" }).getByRole("button", { name: "Tom Baker" }).click();
    });
    await page.getByRole("button", { name: /^Project/ }).click();
    await dialog(page, "Project").getByRole("checkbox", { name: /C7801/ }).click();
    await dialog(page, "Project").getByRole("button", { name: /^Apply/ }).click();
    await page.getByTestId("list-adder").click();
    const sheet = dialog(page, "New task");
    await expect(sheet.getByRole("button", { name: /^Assignees: Tom Baker/ })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Class: Cat A" })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Reviewer: Ines Duarte" })).toBeVisible();
    // Collapsed, with the pre-filled values in a one-line summary.
    await expect(sheet.getByTestId("more-fields")).toHaveCount(0);
    const summary = sheet.getByTestId("more-summary");
    for (const part of ["Project: C7801", "Status: In progress", "Priority: High", "#survey", "Milestone"]) await expect(summary).toContainText(part);
    await shot(page, "m2f-c2-create-prefilled-collapsed");
    await sheet.getByRole("button", { name: /More fields/ }).click();
    await expect(sheet.getByRole("button", { name: "Status: In progress", exact: true })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "High", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(sheet.getByRole("switch", { name: "Milestone" })).toHaveAttribute("aria-checked", "true");
    await expect(sheet.getByTestId("new-tags")).toContainText("#survey");
    await shot(page, "m2f-c3-create-more-fields");
    await sheet.getByLabel("Title").fill("Pre-filled from the view");
    await sheet.getByRole("button", { name: "Add task" }).click();
    await expect(sheet).toHaveCount(0);
    const post = calls(mock, "POST", /^\/api\/tasks$/).at(-1)!.body as Record<string, unknown>;
    expect(post).toMatchObject({ title: "Pre-filled from the view", project_id: 1, assignees: ["Tom Baker"], status: "in_progress", priority: "high", tags: ["survey"], is_milestone: true, custom_fields: { class: "Cat A", reviewer: "Ines Duarte" } });
    expect(Object.keys(post)).not.toContain("is_gantt_task");
    expect(Object.keys(post)).not.toContain("gantt_color_by");
  });

  test("an Unassigned filter means no assignee; no assignee filter means you", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await page.getByRole("button", { name: /^Assignee/ }).click();
    await dialog(page, "Assignee").getByRole("checkbox", { name: /Unassigned/ }).click();
    await dialog(page, "Assignee").getByRole("button", { name: /^Apply/ }).click();
    await page.getByTestId("list-adder").click();
    const sheet = dialog(page, "New task");
    await expect(sheet.getByRole("button", { name: "Assignees: none" })).toContainText("Unassigned");
    await sheet.getByLabel("Title").fill("Nobody's yet");
    await sheet.getByRole("button", { name: "Add task" }).click();
    await expect(sheet).toHaveCount(0);
    expect((calls(mock, "POST", /^\/api\/tasks$/).at(-1)!.body as { assignees: string[] }).assignees).toEqual([]);
  });

  test("board: a card starts in the column it is added to, with the board's filters; the column's status is not editable into an archived one", async ({ page }) => {
    const { mock } = await bootTasks(page, new Mock(), { mode: "board" });
    await page.getByRole("button", { name: /^View:/ }).click();
    await dialog(page, "Saved views").getByRole("option", { name: /Everything board/ }).click();
    await page.getByRole("tab", { name: /^In review/ }).click();
    await page.getByRole("button", { name: /Add card to In review…/ }).click();
    const sheet = dialog(page, "New task");
    await expect(sheet.getByText("New card · In review")).toBeVisible();
    await expect(sheet.getByTestId("more-summary")).toContainText("Status: In review");
    await shot(page, "m2f-c4-create-board-column");
    await sheet.getByRole("button", { name: /More fields/ }).click();
    await sheet.getByRole("button", { name: /^Status:/ }).click();
    const statuses = dialog(page, "Status");
    await expect(statuses.getByRole("option", { name: /Archived/ })).toHaveCount(0);
    await statuses.getByRole("option", { name: /In progress/ }).click();
    await sheet.getByLabel("Title").fill("A card for review");
    await sheet.getByRole("button", { name: "Add task" }).click();
    const post = calls(mock, "POST", /^\/api\/tasks$/).at(-1)!.body as Record<string, unknown>;
    expect(post).toMatchObject({ title: "A card for review", status: "in_progress", project_id: null });
  });

  test("every space-field type is a proper control: dropdown, person picker, checkbox switch, number, text and date", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await page.getByTestId("list-adder").click();
    const sheet = dialog(page, "New task");
    await sheet.getByLabel("Title").fill("All the fields");
    await sheet.getByRole("button", { name: /^Class:/ }).click();
    await expect(dialog(page, "Class").getByRole("option")).toHaveCount(4); // None + three
    await dialog(page, "Class").getByRole("option", { name: /Cat B/ }).click();
    await sheet.getByRole("button", { name: /^Reviewer:/ }).click();
    const people = dialog(page, "Reviewer");
    await people.getByLabel("Search reviewer").fill("ines");
    await shot(page, "m2f-c5-person-field-picker");
    await people.getByRole("option", { name: /Ines Duarte/ }).click();
    await expect(sheet.getByRole("button", { name: "Reviewer: Ines Duarte" })).toBeVisible();
    const approved = sheet.getByRole("switch", { name: "Approved" });
    await expect(approved).toHaveAttribute("aria-checked", "false");
    await approved.click();
    await expect(approved).toHaveAttribute("aria-checked", "true");
    await sheet.getByLabel("Hours").fill("7.5");
    await sheet.getByLabel("Drawing no.").fill("DWG-42");
    await sheet.getByLabel("Checked on").fill("2026-12-30");
    await shot(page, "m2f-c6-create-space-fields");
    await sheet.getByRole("button", { name: "Add task" }).click();
    await expect(sheet).toHaveCount(0);
    const post = calls(mock, "POST", /^\/api\/tasks$/).at(-1)!.body as { custom_fields: Record<string, unknown> };
    expect(post.custom_fields).toEqual({ class: "Cat B", reviewer: "Ines Duarte", approved: true, hours: 7.5, drawing: "DWG-42", checked: "2026-12-30" });
  });

  test("More fields: project, status, priority, dates (start after due is refused), tags with autocomplete, milestone and a linked note", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await page.getByTestId("list-adder").click();
    const sheet = dialog(page, "New task");
    await sheet.getByLabel("Title").fill("Everything under More");
    await expect(sheet.getByTestId("more-fields")).toHaveCount(0);
    const toggle = sheet.getByRole("button", { name: /More fields/ });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await sheet.getByRole("button", { name: /^Project:/ }).click();
    await dialog(page, "Project").getByLabel("Search projects").fill("refit");
    await dialog(page, "Project").getByRole("option", { name: /R5301/ }).click();
    await sheet.getByRole("button", { name: /^Status:/ }).click();
    await dialog(page, "Status").getByRole("option", { name: /Backlog/ }).click();
    await sheet.getByRole("button", { name: "Urgent", exact: true }).click();
    await sheet.getByLabel("Start date").fill("2026-12-25");
    await sheet.getByLabel("Due date").fill("2026-12-20");
    await expect(sheet.getByTestId("date-note")).toContainText("Start date is after the due date");
    await sheet.getByRole("button", { name: "Add task" }).click();
    await expect(sheet.getByRole("alert").first()).toBeVisible();
    expect(calls(mock, "POST", /^\/api\/tasks$/)).toHaveLength(0);
    await sheet.getByLabel("Start date").fill("2026-12-10");
    await sheet.getByRole("button", { name: "Tag", exact: true }).click();
    await sheet.getByLabel("New tag").fill("str");
    await expect(sheet.getByRole("listbox", { name: "Tag suggestions" })).toContainText("#structure");
    await sheet.getByLabel("New tag").fill("#Sea Trials");
    await page.keyboard.press("Enter");
    await expect(sheet.getByTestId("new-tags")).toContainText("#sea-trials");
    await sheet.getByRole("switch", { name: "Milestone" }).click();
    await sheet.getByRole("button", { name: "Link note" }).click();
    await dialog(page, "Link a note").getByLabel("Find a note").fill("sync weekly");
    await dialog(page, "Link a note").getByRole("option", { name: /Weekly sync/ }).click();
    await expect(sheet.getByText("C7801/Meetings/Weekly sync.md")).toBeVisible();
    await sheet.getByRole("button", { name: "Add task" }).click();
    await expect(sheet).toHaveCount(0);
    const post = calls(mock, "POST", /^\/api\/tasks$/).at(-1)!.body as Record<string, unknown>;
    expect(post).toMatchObject({ title: "Everything under More", project_id: 2, status: "backlog", priority: "urgent", start_date: "2026-12-10", deadline: "2026-12-20", tags: ["sea-trials"], is_milestone: true, note_path: "C7801/Meetings/Weekly sync.md" });
  });

  test("the sheet fits a 360×740 phone with the keyboard up: the title stays visible and Add task stays pinned", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await bootTasks(page);
    await page.getByTestId("list-adder").click();
    const sheet = dialog(page, "New task");
    await sheet.getByLabel("Title").fill("Small phone");
    await page.setViewportSize({ width: 360, height: 480 });
    await page.waitForTimeout(400);
    const add = (await sheet.getByRole("button", { name: "Add task" }).boundingBox())!;
    expect(add.y + add.height).toBeLessThanOrEqual(480);
    expect(add.height).toBeGreaterThanOrEqual(40);
    expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await shot(page, "m2f-c7-create-360-keyboard");
  });
});

// ---- D) Assignees in + Filters -----------------------------------------------------------------------------------------------------

test.describe("D) Assignees filter", () => {
  test("toggle Unassigned and people, see the live count, Apply keeps the chip in step, Reset clears; the badge is not doubled", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await page.getByRole("button", { name: /\+ Filters/ }).click();
    const sheet = dialog(page, "Filters");
    const group = sheet.getByRole("group", { name: "Assignees" });
    await expect(group.getByRole("button", { name: "Unassigned" })).toBeVisible();
    await expect(group.getByRole("button", { name: /Jose Rodrigues/ })).toContainText("you");
    for (const name of ["AM", "Ines Duarte", "Tom Baker", "Priya Nair", "Wen Li"]) await expect(group.getByRole("button", { name })).toBeVisible();
    expect((await group.getByRole("button", { name: "Tom Baker" }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await group.getByRole("button", { name: "Unassigned" }).click();
    await group.getByRole("button", { name: "Tom Baker" }).click();
    await expect(group.getByRole("button", { name: "Tom Baker" })).toHaveAttribute("aria-pressed", "true");
    // C7801 + (unassigned or Tom Baker): 13, 15 (Tom is one of five) and 17.
    await expect(sheet.getByRole("button", { name: /^Apply \(3 results\)/ })).toBeVisible();
    await shot(page, "m2f-d1-filters-assignees");
    await sheet.getByRole("button", { name: /^Apply/ }).click();
    await expect(page.getByRole("button", { name: /^Assignee: Unassigned \+1/ })).toBeVisible();
    await expect(rows(page)).toHaveCount(3);
    expect(calls(mock, "GET", /assignee=Tom\+Baker|assignee=Tom%20Baker/).length).toBeGreaterThan(0);
    // Assignee lives on its own chip: the + Filters badge does not count it.
    await expect(page.getByRole("button", { name: /\+ Filters/ })).not.toContainText(/\d/);
    await page.getByRole("button", { name: /\+ Filters/ }).click();
    await expect(dialog(page, "Filters").getByRole("group", { name: "Assignees" }).getByRole("button", { name: "Tom Baker" })).toHaveAttribute("aria-pressed", "true");
    await dialog(page, "Filters").getByRole("button", { name: "Reset" }).click();
    await expect(dialog(page, "Filters").getByRole("group", { name: "Assignees" }).getByRole("button", { pressed: true })).toHaveCount(0);
    await dialog(page, "Filters").getByRole("button", { name: /^Apply/ }).click();
    await expect(page.getByRole("button", { name: /^Assignee$/ })).toBeVisible();
  });

  test("a long roster gets a filter box, and a name already in the filter but not in People still shows", async ({ page }) => {
    const many = Array.from({ length: 11 }, (_, i) => ({ ...PEOPLE[1], id: 50 + i, name: i === 0 ? "Jose Rodrigues" : `Person ${i}`, is_me: i === 0, space_id: 1 }));
    const mock = new Mock();
    mock.state.views.push({ id: 9, space_id: 1, name: "Dana's work", view_type: "list", filters: { ...mock.state.views[0].filters, project_id: null, assignee: ["Dana External"] } });
    await mockApi(page, mock);
    await page.route("**/api/people**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(many) }));
    await page.goto("/m/");
    await nav(page).getByRole("button", { name: "Tasks" }).click();
    await expect(rows(page).first()).toBeVisible();
    // A saved view (made on the desktop) names someone who is not in People.
    await page.getByRole("button", { name: /^View:/ }).click();
    await dialog(page, "Saved views").getByRole("option", { name: /Dana's work/ }).click();
    await page.getByRole("button", { name: /\+ Filters/ }).click();
    const sheet = dialog(page, "Filters");
    const group = sheet.getByRole("group", { name: "Assignees" });
    await expect(group.getByRole("button", { name: "Dana External" })).toHaveAttribute("aria-pressed", "true");
    await sheet.getByLabel("Filter people").fill("person 7");
    await expect(group.getByRole("button", { name: "Person 7" })).toBeVisible();
    await expect(group.getByRole("button", { name: "Person 3" })).toHaveCount(0);
    await shot(page, "m2f-d2-filters-assignees-roster");
  });
});

// ---- E) Any-order search ----------------------------------------------------------------------------------------------------------

test.describe("E) any-order keywords", () => {
  async function openRefPicker(page: Page) {
    const mock = new Mock();
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "Inbox" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Loose thought" }).first().getByRole("button").first().click();
    await page.locator("[data-testid=note-editor]:visible").locator(".ProseMirror").click();
    await page.getByRole("button", { name: "Attach" }).click();
    await page.getByRole("menuitem", { name: "Reference task" }).click();
    return page.getByRole("dialog", { name: "Reference a task" });
  }

  test("Reference task: project code, title words, status, tags and assignees match in any order", async ({ page }) => {
    const picker = await openRefPicker(page);
    const find = picker.getByLabel("Find a task");
    const results = picker.getByRole("button", { name: /#\d+/ });
    await find.fill("C7801 steel");
    await expect(results).toHaveCount(1);
    await expect(results.first()).toContainText("Order the steel");
    await find.fill("steel C7801");
    await expect(results).toHaveCount(1);
    await shot(page, "m2f-e1-ref-picker-any-order");
    await find.fill("survey hull c7801 book");
    await expect(results.first()).toContainText("Book the class survey");
    await find.fill("done tom");
    await expect(picker.getByText("No tasks match.")).toBeVisible();
    await find.fill("in progress AM");
    await expect(results.first()).toContainText("Order the steel");
    await find.fill("#12 steel");
    await expect(results).toHaveCount(1);
  });

  test("Reference note: title, path and tags in any order", async ({ page }) => {
    const mock = new Mock();
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "Inbox" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Loose thought" }).first().getByRole("button").first().click();
    await page.locator("[data-testid=note-editor]:visible").locator(".ProseMirror").click();
    await page.getByRole("button", { name: "Attach" }).click();
    await page.getByRole("menuitem", { name: "Reference note" }).click();
    const picker = page.getByRole("dialog", { name: "Reference a note" });
    await picker.getByLabel("Find a note").fill("stability c7801 design");
    await expect(picker.getByRole("button", { name: /Stability booklet/ })).toBeVisible();
    await picker.getByLabel("Find a note").fill("design stability");
    await expect(picker.getByRole("button", { name: /Stability booklet/ })).toBeVisible();
    await picker.getByLabel("Find a note").fill("meeting weekly");
    await expect(picker.getByRole("button", { name: /Weekly sync/ })).toBeVisible();
    await picker.getByLabel("Find a note").fill("meeting stability");
    await expect(picker.getByText("No notes match.")).toBeVisible();
  });

  test("task pickers (dependencies) and the list search take the same any-order words, with tags and assignees", async ({ page }) => {
    await bootTasks(page);
    // Dependency picker.
    const sheet = await openTask(page, "Draft the sea trial", "Task 20");
    await sheet.getByRole("button", { name: /Dependencies/ }).click();
    await sheet.getByRole("button", { name: "Add to Blocked by" }).click();
    const picker = dialog(page, "Blocked by");
    await picker.getByLabel("Find a task").fill("R5301 bilge");
    await expect(picker.getByRole("option")).toHaveCount(1);
    await picker.getByLabel("Find a task").fill("bilge R5301");
    await expect(picker.getByRole("option", { name: /Check bilge pump/ })).toBeVisible();
    await picker.getByLabel("Find a task").fill("Ines in review");
    await expect(picker.getByRole("option", { name: /Check bilge pump/ })).toBeVisible();
    await picker.getByLabel("Find a task").fill("drawing C7801");
    await expect(picker.getByRole("option", { name: /Update GA drawing/ })).toBeVisible();
    await shot(page, "m2f-e2-task-picker-any-order");
    await page.goBack();
    await sheet.getByRole("button", { name: "Close task" }).click();
    // List search.
    await page.getByRole("button", { name: "Search tasks" }).click();
    await page.getByRole("searchbox", { name: "Search tasks" }).fill("steel order");
    await expect(rows(page)).toHaveCount(1);
    await page.getByRole("searchbox", { name: "Search tasks" }).fill("#survey c7801 jose");
    await expect(rows(page)).toHaveCount(1);
    await expect(row(page, "Book the class survey")).toBeVisible();
    await page.getByRole("searchbox", { name: "Search tasks" }).fill("rudder zzzz");
    await expect(rows(page)).toHaveCount(0);
  });
});

// ---- F) Desktop-style pills --------------------------------------------------------------------------------------------------------

const PILLS =
  'See [Order the steel](/tasks/backlog?taskId=12 "ref:task") and [Gone task](/tasks/backlog?taskId=999 "ref:task") and [Stability booklet](/note?space=1&path=C7801%2FDesign%2FStability%20booklet.md "ref:note") and [Supplier](https://example.com/steel "ref:url") and [Y:\\Drive\\plan.pdf](Y:\\Drive\\plan.pdf "ref:url").\n';
const IN_PROGRESS = "rgb(108, 182, 234)";

test.describe("F) reference pills", () => {
  test("viewer: a checked-box icon and a live [STATUS] on task pills, page and globe icons on the rest, server paths stay inert", async ({ page }) => {
    const mock = new Mock();
    mock.notes["C7801/Meetings/Weekly sync.md"].content = PILLS;
    const { errors } = await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "C7801" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Meetings" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Weekly sync" }).first().getByRole("button").first().click();
    const body = page.getByTestId("note-body");
    const task = body.locator(".reference-pill.task", { hasText: "Order the steel" });
    await expect(task.locator("svg")).toHaveCount(1);
    await expect(task.getByTestId("pill-status")).toHaveText("[IN PROGRESS]");
    await expect(task.getByTestId("pill-status")).toHaveCSS("color", IN_PROGRESS);
    // A task that is gone shows no status.
    const gone = body.locator(".reference-pill.task", { hasText: "Gone task" });
    await expect(gone.locator("svg")).toHaveCount(1);
    await expect(gone.getByTestId("pill-status")).toHaveCount(0);
    await expect(body.locator(".reference-pill.note svg")).toHaveCount(1);
    await expect(body.locator(".reference-pill.url svg")).toHaveCount(1);
    await expect(body.locator(".inert-path")).toHaveText("Y:\\Drive\\plan.pdf");
    await expect(body.locator(".inert-path svg")).toHaveCount(0);
    await expect(body.locator("a[href^='Y:']")).toHaveCount(0);
    // Every pill stays inside the column.
    const col = (await body.boundingBox())!;
    for (const p of await body.locator(".reference-pill").all()) {
      const b = (await p.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(col.x + col.width + 1);
      expect(b.height).toBeGreaterThanOrEqual(26);
    }
    await shot(page, "m2f-f1-pills-viewer");
    // It follows the task: a change announced anywhere re-colours and re-labels it.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("copilot:task-changed", { detail: { id: 12, task: { id: 12, status: "done" }, source: "test" } })));
    await expect(task.getByTestId("pill-status")).toHaveText("[DONE]");
    await expect(task.getByTestId("pill-status")).toHaveCSS("color", "rgb(86, 200, 168)");
    // Tapping the pill still opens the task.
    await task.click();
    await expect(dialog(page, "Task 12")).toBeVisible();
    expect(errors).toEqual([]);
    expect(localFileCalls(mock)).toHaveLength(0);
  });

  test("draft editor: the same icons and live status on pills, a long title wraps inside its pill, and saving keeps the markdown the desktop reads", async ({ page }) => {
    const mock = new Mock();
    mock.notes["C7801/Design/Stability booklet.md"].content = `${PILLS}\n[Review structural calculations for the keel plate thickness against classification society rules revision 2026 appendix C](/tasks/backlog?taskId=15 "ref:task")\n`;
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "C7801" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Design" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Stability booklet" }).first().getByRole("button").first().click();
    const editor = page.locator("[data-testid=note-editor]:visible").locator(".ProseMirror");
    await expect(editor).toBeVisible();
    const task = editor.locator(".reference-pill.task", { hasText: "Order the steel" });
    await expect(task.locator("svg")).toHaveCount(1);
    await expect(task.getByTestId("pill-status")).toHaveText("[IN PROGRESS]");
    await expect(editor.locator(".reference-pill.note svg")).toHaveCount(1);
    await expect(editor.locator(".reference-pill.url svg")).toHaveCount(1);
    await expect(editor.locator(".inert-path")).toHaveText("Y:\\Drive\\plan.pdf");
    const long = editor.locator(".reference-pill.task", { hasText: "Review structural calculations" });
    await expect(long.getByTestId("pill-status")).toHaveText("[BLOCKED]");
    const lb = (await long.boundingBox())!;
    const eb = (await editor.boundingBox())!;
    expect(lb.height).toBeGreaterThan(40);
    expect(lb.x + lb.width).toBeLessThanOrEqual(eb.x + eb.width + 1);
    // The icon and status sit on the first line, left of the wrapping label.
    const icon = (await long.locator("svg").boundingBox())!;
    const label = (await long.locator(".reference-pill-label").boundingBox())!;
    expect(icon.x + icon.width).toBeLessThanOrEqual(label.x);
    expect(icon.y).toBeLessThan(lb.y + 20);
    expect(await long.evaluate((el) => getComputedStyle(el).borderRadius)).toBe("12px");
    await shot(page, "m2f-f2-pills-editor");
    // A real edit saves the pills back as the desktop writes them.
    await editor.locator("p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Edited.");
    await expect.poll(() => mock.puts.some((p) => String(p.content ?? "").includes("Edited.")), { timeout: 6000 }).toBe(true);
    const saved = String(mock.puts.at(-1)!.content);
    expect(saved).toContain('[Order the steel](/tasks/backlog?taskId=12 "ref:task")');
    expect(saved).toContain('"ref:note")');
    expect(saved).toContain('"ref:url")');
    expect(saved).toContain("Y:\\Drive\\plan.pdf");
  });

  test("a pill picked in a task description or comment carries the status too, and the task opens from the saved description", async ({ page }) => {
    const mock = new Mock();
    mock.state.get(13)!.description = 'Needs [Order the steel](/tasks/backlog?taskId=12 "ref:task") first.';
    mock.state.get(13)!.comments = [{ id: "k1", author: "AM", text: 'Blocked by [Chase class approval](/tasks/backlog?taskId=23 "ref:task")', created_at: "2026-12-20T09:14:00", updated_at: null }];
    await bootTasks(page, mock);
    const sheet = await openTask(page, "Confirm rudder bearing", "Task 13");
    const d = sheet.getByTestId("task-description").locator(".reference-pill.task");
    await expect(d.getByTestId("pill-status")).toHaveText("[IN PROGRESS]");
    const c = sheet.getByTestId("comment").locator(".reference-pill.task");
    await expect(c.getByTestId("pill-status")).toHaveText("[BLOCKED]");
    await shot(page, "m2f-f3-pills-task-sheet");
    await sheet.getByRole("button", { name: "Edit description" }).click();
    const box = sheet.getByRole("textbox", { name: "Description" });
    await expect(box.locator(".reference-pill.task").getByTestId("pill-status")).toHaveText("[IN PROGRESS]");
    await shot(page, "m2f-f4-pills-description-editor");
  });
});
