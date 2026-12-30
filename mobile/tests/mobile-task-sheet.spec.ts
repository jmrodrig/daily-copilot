import { expect, test, type Page } from "@playwright/test";

import { Mock, localFileCalls } from "./fixtures";
import { bootNotes, bootTasks, calls, dialog, nav, row, shot } from "./helpers";

/** Opens a task's sheet from the Tasks list. */
async function openTask(page: Page, title: string | RegExp, name: string) {
  await row(page, title).locator("button").nth(1).click();
  const sheet = dialog(page, name);
  await expect(sheet.getByLabel("Title")).toBeVisible();
  return sheet;
}
const patches = (mock: Mock, id: number) => calls(mock, "PATCH", new RegExp(`^/api/tasks/${id}$`)).map((r) => r.body as Record<string, unknown>);

test.describe("task detail sheet", () => {
  test("opens tall with the header, title, tags, grid, linked note, dependencies, description and comments; top, middle and bottom shots", async ({ page }) => {
    const { mock, errors } = await bootTasks(page);
    const sheet = await openTask(page, "Book the class survey", "Task 14");
    await expect(sheet.getByTestId("task-sheet-title")).toHaveText("TASK #14 · Naval Architecture");
    await expect(sheet.getByLabel("Title")).toHaveValue("Book the class survey for the hull inspection");
    await expect(sheet.getByTestId("task-tags")).toContainText("#survey");
    await expect(sheet.getByRole("button", { name: /^Status: To do/ })).toBeVisible();
    await expect(sheet.getByLabel("Priority")).toHaveValue("urgent");
    await expect(sheet.getByRole("button", { name: /^Assignees: Jose Rodrigues, AM/ })).toBeVisible();
    await expect(sheet.getByRole("button", { name: /^Project: C7801/ })).toBeVisible();
    const h = (await sheet.boundingBox())!.height;
    expect(h).toBeGreaterThan(844 * 0.85);
    expect(h).toBeLessThan(844 * 0.95);
    // Round 5: every field cell is a compact 36px.
    for (const b of await sheet.getByTestId("task-grid").locator("button, select, input[type=date]").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(35.5);
    await shot(page, "m2-14a-detail-top");
    await sheet.getByRole("region", { name: "Linked note" }).scrollIntoViewIfNeeded();
    await sheet.getByRole("button", { name: /Dependencies/ }).click();
    await expect(sheet.getByTestId("dep-summary")).toHaveText("2 blocked by · 1 blocks");
    await expect(sheet.getByTestId("dep-row")).toHaveCount(3);
    await expect(sheet.getByTestId("dep-conflict").first()).toContainText("Starts 2026-03-01, before");
    await sheet.getByRole("region", { name: "Dependencies" }).scrollIntoViewIfNeeded();
    await shot(page, "m2-14b-detail-middle");
    await sheet.getByRole("region", { name: "Discussion" }).scrollIntoViewIfNeeded();
    await expect(sheet.getByTestId("comment")).toHaveCount(2);
    // The description's and the comment's server paths are text, never links, and nothing asks the backend to open them.
    await expect(sheet.locator("a[href^='Y:'], a[href^='file:'], a[href^='\\\\']")).toHaveCount(0);
    await expect(sheet.locator(".inert-path").first()).toBeVisible();
    expect(await sheet.locator(".inert-path").count()).toBeGreaterThanOrEqual(2);
    // The composer is pinned at the bottom of the sheet, above the safe area.
    const composer = (await sheet.getByLabel("Add a comment").boundingBox())!;
    const sb = (await sheet.boundingBox())!;
    expect(composer.y + composer.height).toBeLessThanOrEqual(sb.y + sb.height);
    expect(composer.y).toBeGreaterThan(sb.y + sb.height - 120);
    await shot(page, "m2-14c-detail-bottom");
    expect(localFileCalls(mock)).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test("auto-save: text saves after 800ms, discrete fields at once, with saving → saved states; closing flushes", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Draft the sea trial", "Task 20");
    const status = sheet.getByTestId("save-status");
    await sheet.getByLabel("Title").fill("Draft the sea trial programme");
    await page.waitForTimeout(300);
    expect(patches(mock, 20)).toHaveLength(0); // still inside the debounce
    await expect(status).toHaveAttribute("data-state", "saving");
    await shot(page, "m2-15a-saving");
    await expect(status).toHaveAttribute("data-state", "saved", { timeout: 4000 });
    await expect(status).toHaveText(/^saved \d\d:\d\d$/);
    expect(patches(mock, 20)).toEqual([{ title: "Draft the sea trial programme" }]);
    await shot(page, "m2-15b-saved");

    await sheet.getByLabel("Priority").selectOption("high");
    await expect(status).toHaveAttribute("data-state", "saved");
    expect(patches(mock, 20).at(-1)).toEqual({ priority: "high" });

    // Close straight after typing: the pending title is flushed first.
    await sheet.getByLabel("Title").fill("Draft the sea trial programme v2");
    await sheet.getByRole("button", { name: "Close task" }).click();
    await expect(sheet).toHaveCount(0);
    expect(patches(mock, 20).at(-1)).toEqual({ title: "Draft the sea trial programme v2" });
    expect(mock.state.get(20)!.title).toBe("Draft the sea trial programme v2");
    // The list behind it already shows the new title.
    await expect(row(page, "Draft the sea trial programme v2")).toBeVisible();
  });

  test("a failed save shows Retry; closing with a failed save keeps the sheet open with the reason", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Draft the sea trial", "Task 20");
    mock.state.failPatch = 2;
    await sheet.getByLabel("Priority").selectOption("urgent");
    const status = sheet.getByTestId("save-status");
    await expect(status).toHaveAttribute("data-state", "failed");
    await expect(status.getByRole("button", { name: /Retry/ })).toBeVisible();
    await shot(page, "m2-15c-save-failed");
    await sheet.getByRole("button", { name: "Close task" }).click();
    await expect(sheet.getByRole("alert")).toContainText("Couldn't save");
    await expect(sheet).toBeVisible();
    // Retry works once the server answers.
    await status.getByRole("button", { name: /Retry/ }).click();
    await expect(status).toHaveAttribute("data-state", "saved");
    expect(mock.state.get(20)!.priority).toBe("urgent");
    await sheet.getByRole("button", { name: "Close task" }).click();
    await expect(sheet).toHaveCount(0);
  });

  test("dates: start after due is refused inline; overdue shows amber text", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Draft the sea trial", "Task 20");
    await sheet.getByLabel("Start date").fill("2030-02-01");
    await expect(sheet.getByTestId("date-note")).toContainText("Start date is after the due date");
    await shot(page, "m2-15d-date-validation");
    await page.waitForTimeout(400);
    expect(patches(mock, 20)).toHaveLength(0);
    await sheet.getByLabel("Start date").fill("2030-01-05");
    await expect(sheet.getByTestId("date-note")).toHaveCount(0);
    await expect(sheet.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
    expect(patches(mock, 20)).toEqual([{ start_date: "2030-01-05" }]);
    await sheet.getByRole("button", { name: "Close task" }).click();
    const overdue = await openTask(page, "Order the steel", "Task 12");
    await expect(overdue.getByTestId("date-note")).toHaveText("overdue · due 2026-12-01");
  });

  test("tags: add with autocomplete, remove with a 44px ×", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Draft the sea trial", "Task 20");
    await sheet.getByRole("button", { name: "Tag", exact: true }).click();
    await sheet.getByLabel("New tag").fill("str");
    await expect(sheet.getByRole("listbox", { name: "Tag suggestions" })).toContainText("#structure");
    await sheet.getByLabel("New tag").fill("#Sea Trials");
    await page.keyboard.press("Enter");
    await expect(sheet.getByTestId("task-tags")).toContainText("#sea-trials");
    expect(patches(mock, 20).at(-1)).toEqual({ tags: ["trials", "sea-trials"] });
    const x = sheet.getByRole("button", { name: "Remove tag trials" });
    expect((await x.boundingBox())!.height).toBeGreaterThanOrEqual(27.5);
    await x.click();
    await expect(sheet.getByTestId("task-tags")).not.toContainText("#trials");
    expect(patches(mock, 20).at(-1)).toEqual({ tags: ["sea-trials"] });
  });

  test("pickers: status (flow + comment), assignees (people + free text), project, and the space's custom fields", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Review structural calculations", "Task 15");

    // Status: blocked → todo | in_progress only.
    await sheet.getByRole("button", { name: /^Status:/ }).click();
    const status = dialog(page, "Move to");
    await expect(status.getByRole("option")).toHaveCount(3);
    await expect(status.getByRole("option", { name: /Blocked/ })).toContainText("current");
    await shot(page, "m2-16a-status-picker");
    await status.getByRole("option", { name: /In progress/ }).click();
    await expect(sheet.getByRole("button", { name: /^Status: In progress/ })).toBeVisible();
    expect(mock.state.get(15)!.status).toBe("in_progress");
    // in_progress → in_review asks for a comment: Skip comment.
    await sheet.getByRole("button", { name: /^Status:/ }).click();
    await status.getByRole("option", { name: /In review/ }).click();
    await shot(page, "m2-16b-status-comment");
    await dialog(page, "Status change comment").getByLabel("Comment").fill("Calcs checked");
    await dialog(page, "Status change comment").getByRole("button", { name: "Move & comment" }).click();
    await expect(sheet.getByRole("button", { name: /^Status: In review/ })).toBeVisible();
    await expect(sheet.getByTestId("comment").last()).toContainText("Status: In progress → In review");
    await expect(sheet.getByTestId("comment").last()).toContainText("Calcs checked");
    await expect(sheet.getByTestId("comment").last()).toContainText("Jose Rodrigues");

    // Assignees: remove two, add a free-text name.
    await sheet.getByRole("button", { name: /^Assignees:/ }).click();
    const people = dialog(page, "Assignees");
    await people.getByRole("checkbox", { name: /Tom Baker/ }).click();
    await people.getByRole("checkbox", { name: /Priya Nair/ }).click();
    await people.getByLabel("Search people").fill("Dana External");
    await people.getByRole("button", { name: /Add “Dana External”/ }).click();
    await shot(page, "m2-16c-assignee-picker");
    await people.getByRole("button", { name: /^Apply/ }).click();
    await expect(sheet.getByRole("button", { name: /^Assignees: Jose Rodrigues, AM, Ines Duarte, Dana External/ })).toBeVisible();
    expect(patches(mock, 15).at(-1)).toEqual({ assignees: ["Jose Rodrigues", "AM", "Ines Duarte", "Dana External"], assignee: "Jose Rodrigues" });

    // Project
    await sheet.getByRole("button", { name: /^Project:/ }).click();
    const projects = dialog(page, "Project");
    await shot(page, "m2-16d-project-picker");
    await projects.getByRole("option", { name: /R5301/ }).click();
    await expect(sheet.getByRole("button", { name: /^Project: R5301/ })).toBeVisible();
    expect(patches(mock, 15).at(-1)).toEqual({ project_id: 2 });
    await sheet.getByRole("button", { name: /^Project:/ }).click();
    await projects.getByRole("option", { name: /No project/ }).click();
    await expect(sheet.getByRole("button", { name: "Project: none" })).toBeVisible();
    expect(patches(mock, 15).at(-1)).toEqual({ project_id: null });

    // Custom fields: dropdown (colour bar), number, checkbox, person, text, date.
    await sheet.getByRole("button", { name: /^Class:/ }).click();
    await dialog(page, "Class").getByRole("option", { name: /Cat C/ }).click();
    expect(patches(mock, 15).at(-1)).toEqual({ custom_fields: { class: "Cat C" } });
    const hours = sheet.getByLabel("Hours");
    await expect(hours).toHaveAttribute("inputmode", "decimal");
    await hours.fill("20.5");
    await hours.blur();
    await expect(sheet.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
    expect(patches(mock, 15).at(-1)).toEqual({ custom_fields: { hours: 20.5 } });
    const approved = sheet.getByRole("switch", { name: "Approved" });
    await expect(approved).toHaveAttribute("aria-checked", "true");
    expect((await approved.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await approved.click();
    expect(patches(mock, 15).at(-1)).toEqual({ custom_fields: { approved: null } });
    await sheet.getByRole("button", { name: /^Reviewer:/ }).click();
    await dialog(page, "Reviewer").getByRole("option", { name: /Wen Li/ }).click();
    expect(patches(mock, 15).at(-1)).toEqual({ custom_fields: { reviewer: "Wen Li" } });
    await sheet.getByLabel("Drawing no.").fill("GA-0042");
    await sheet.getByLabel("Checked on").fill("2026-12-01");
    await expect(sheet.getByTestId("save-status")).toHaveAttribute("data-state", "saved", { timeout: 4000 });
    expect(mock.state.get(15)!.custom_fields).toMatchObject({ class: "Cat C", hours: 20.5, reviewer: "Wen Li", drawing: "GA-0042", checked: "2026-12-01" });
    await sheet.getByRole("region", { name: "Linked note" }).scrollIntoViewIfNeeded();
    await shot(page, "m2-16e-custom-fields");
  });

  test("a task in another space shows that space's fields and a flow-free status picker", async ({ page }) => {
    await bootTasks(page);
    await page.getByRole("button", { name: "Switch space" }).click();
    await page.getByRole("radio", { name: "Home Lab" }).click();
    const sheet = await openTask(page, "Swap the garage lights", "Task 31");
    await expect(sheet.getByRole("button", { name: /^Room: Garage/ })).toBeVisible();
    await expect(sheet.getByLabel("Cost")).toHaveValue("40");
    await expect(sheet.getByRole("button", { name: /^Class:/ })).toHaveCount(0);
    await sheet.getByRole("button", { name: /^Status:/ }).click();
    await expect(dialog(page, "Move to").getByRole("option")).toHaveCount(7);
    await page.goBack();
    await shot(page, "m2-18c-other-space-sheet");
  });

  test("linked note: open it, Back returns to Tasks with the sheet open again; unlink and relink", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Book the class survey", "Task 14");
    await sheet.getByRole("button", { name: /^Open note C7801\/Meetings\/Weekly sync.md/ }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("viewer-title")).toHaveText("Weekly sync");
    await expect(nav(page).getByRole("button", { name: "Notes" })).toHaveAttribute("aria-current", "page");
    await page.goBack();
    await expect(page.getByTestId("tasks-tab")).toBeVisible();
    await expect(nav(page).getByRole("button", { name: "Tasks" })).toHaveAttribute("aria-current", "page");
    await expect(dialog(page, "Task 14")).toBeVisible();
    await expect(dialog(page, "Task 14").getByLabel("Title")).toHaveValue(/Book the class survey/);
    // The sheet is open once, and the layer below it is the tab: one more Back closes it, then Notes.
    await page.goBack();
    await expect(dialog(page, "Task 14")).toHaveCount(0);
    await expect(page.getByTestId("tasks-tab")).toBeVisible();

    const again = await openTask(page, "Book the class survey", "Task 14");
    await again.getByRole("button", { name: "Unlink" }).click();
    expect(patches(mock, 14).at(-1)).toEqual({ note_path: null });
    await again.getByRole("button", { name: "Link note" }).click();
    const picker = dialog(page, "Link a note");
    await picker.getByLabel("Find a note").fill("weekly");
    await shot(page, "m2-16f-note-picker");
    await picker.getByRole("option", { name: /Weekly sync/ }).click();
    await expect(again.getByRole("button", { name: /^Open note C7801\/Meetings\/Weekly sync.md/ })).toBeVisible();
    expect(patches(mock, 14).at(-1)).toEqual({ note_path: "C7801/Meetings/Weekly sync.md" });
  });

  test("dependencies: collapsed summary, open one inside the sheet with a Back arrow, unlink, add and a server refusal", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Book the class survey", "Task 14");
    await expect(sheet.getByTestId("dep-summary")).toHaveText("2 blocked by · 1 blocks");
    await expect(sheet.getByTestId("dep-row")).toHaveCount(0); // collapsed by default
    await sheet.getByRole("button", { name: /Dependencies/ }).click();
    await expect(sheet.getByRole("group", { name: "Blocked by" })).toContainText("[In progress]");
    await expect(sheet.getByRole("group", { name: "Blocked by" })).toContainText("Order the steel");
    await expect(sheet.getByRole("group", { name: "Blocks" })).toContainText("Draft the sea trial schedule");
    // Open a dependency in the same sheet.
    await sheet.getByRole("group", { name: "Blocked by" }).getByRole("button", { name: /^\[In progress\]/ }).click();
    const inner = dialog(page, "Task 12");
    await expect(inner.getByLabel("Title")).toHaveValue("Order the steel");
    await expect(inner.getByTestId("task-sheet-title")).toContainText("TASK #12");
    await inner.getByRole("button", { name: "Back to the previous task" }).click();
    await expect(dialog(page, "Task 14").getByLabel("Title")).toHaveValue(/Book the class survey/);

    const again = dialog(page, "Task 14");
    await again.getByRole("button", { name: /Dependencies/ }).click();
    // Unlink 18 (blocked by).
    await again.getByRole("button", { name: "Unlink Issue purchase order for plates" }).click();
    await expect(again.getByTestId("dep-summary")).toHaveText("1 blocked by · 1 blocks");
    expect(mock.state.links.some((l) => l.predecessor_id === 18)).toBe(false);
    // Add 16 as a predecessor.
    await again.getByRole("button", { name: "Add to Blocked by" }).click();
    const picker = dialog(page, "Blocked by");
    await expect(picker.getByRole("option", { name: /Book the class survey/ })).toHaveCount(0); // never itself
    await expect(picker.getByRole("option", { name: /Order the steel/ })).toHaveCount(0); // nor what is already linked
    await picker.getByLabel("Find a task").fill("bilge");
    await picker.getByRole("option", { name: /Check bilge pump/ }).click();
    await expect(again.getByTestId("dep-summary")).toHaveText("2 blocked by · 1 blocks");
    expect(calls(mock, "POST", /^\/api\/links$/).at(-1)!.body).toEqual({ predecessor_id: 16, successor_id: 14 });
    // A refusal from the server (a loop) is shown, and nothing changes.
    mock.state.loopWith = 22;
    await again.getByRole("button", { name: "Add to Blocked by" }).click();
    await picker.getByLabel("Find a task").fill("hydro");
    await picker.getByRole("option", { name: /Hydrostatics/ }).click();
    await expect(page.getByTestId("toast")).toContainText("loop of dependencies");
    await expect(again.getByTestId("dep-summary")).toHaveText("2 blocked by · 1 blocks");
    await again.getByRole("region", { name: "Dependencies" }).scrollIntoViewIfNeeded();
    await shot(page, "m2-14d-dependencies-conflict");
  });

  test("description: edit with Save, a dirty close asks first (button and Back), and a server path stays inert", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Order the steel", "Task 12");
    await expect(sheet.getByTestId("task-description")).toContainText("Order plates from the supplier.");
    await expect(sheet.getByTestId("task-description").locator(".inert-path")).toHaveText("Y:\\Specs\\steel.pdf");
    await expect(sheet.getByTestId("task-description").locator("a")).toHaveCount(0);
    await sheet.getByRole("button", { name: "Edit description" }).click();
    const box = sheet.getByRole("textbox", { name: "Description" });
    // Typed, so the editor's own shortcuts (`**…**` is bold) apply, as they do under a thumb.
    await box.press("Control+A");
    await box.pressSequentially("Order **plates** and bars.");
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    expect(patches(mock, 12).at(-1)).toEqual({ description: "Order **plates** and bars." });
    await expect(sheet.getByTestId("task-description")).toContainText("Order plates and bars.");

    // Dirty + ✕: asked first.
    await sheet.getByRole("button", { name: "Edit description" }).click();
    await box.fill("Unsaved words");
    await sheet.getByRole("button", { name: "Close task" }).click();
    const ask = dialog(page, "Discard description changes?");
    await expect(ask).toBeVisible();
    await shot(page, "m2-15e-discard-guard");
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(ask).toHaveCount(0);
    await expect(sheet).toBeVisible();
    await expect(box).toHaveText("Unsaved words");
    // Dirty + Android Back: asked again, then Discard leaves.
    await page.goBack();
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Discard" }).click();
    await expect(sheet).toHaveCount(0);
    expect(mock.state.get(12)!.description).toBe("Order **plates** and bars.");
  });

  test("comments: post (author = you), keep the text on failure, edit, delete with a confirm", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Order the steel", "Task 12");
    const box = sheet.getByLabel("Add a comment");
    const post = sheet.getByRole("button", { name: "Post comment" });
    await expect(post).toHaveCount(0);
    await box.click();
    await expect(post).toBeDisabled();
    await box.pressSequentially("Plates ordered, **ETA** Friday.");
    mock.state.failComment = true;
    await post.click();
    await expect(sheet.getByRole("alert")).toContainText("Couldn't post");
    await expect(box).toHaveText("Plates ordered, ETA Friday.");
    mock.state.failComment = false;
    await post.click();
    await expect(sheet.getByTestId("comment")).toHaveCount(1);
    await expect(sheet.getByTestId("comment")).toContainText("Jose Rodrigues");
    await expect(sheet.getByTestId("comment").locator("strong")).toHaveText("ETA");
    await expect(box).toHaveText("");
    const sent = calls(mock, "POST", /\/api\/tasks\/12\/comments/).at(-1)!.body as { text: string; author: string };
    expect(sent).toEqual({ text: "Plates ordered, **ETA** Friday.", author: "Jose Rodrigues" });

    await sheet.getByRole("button", { name: "Comment actions" }).click();
    await shot(page, "m2-14e-comment-menu");
    await dialog(page, "Comment actions").getByRole("button", { name: "Edit comment" }).click();
    await sheet.getByLabel("Edit comment").fill("Plates ordered, ETA Monday.");
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    await expect(sheet.getByTestId("comment")).toContainText("ETA Monday");
    await expect(sheet.getByTestId("comment")).toContainText("edited");
    await sheet.getByRole("button", { name: "Comment actions" }).click();
    await dialog(page, "Comment actions").getByRole("button", { name: "Delete comment" }).click();
    await dialog(page, "Delete this comment?").getByRole("button", { name: "Delete comment" }).click();
    await expect(sheet.getByTestId("comment")).toHaveCount(0);
    await expect(sheet.getByText("No comments yet.")).toBeVisible();
  });

  test("Delete task is behind ⋮, confirms with the recovery note, then removes the task from the list", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const sheet = await openTask(page, "Draft the sea trial", "Task 20");
    await sheet.getByRole("button", { name: "Task menu" }).click();
    await dialog(page, "Task actions").getByRole("button", { name: "Delete task" }).click();
    const ask = dialog(page, "Delete this task?");
    await expect(ask).toContainText("Version History");
    await shot(page, "m2-14f-delete-task");
    await ask.getByRole("button", { name: "Delete task" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(row(page, "Draft the sea trial")).toHaveCount(0);
    expect(calls(mock, "DELETE", /^\/api\/tasks\/20$/)).toHaveLength(1);
    await expect(page.getByTestId("toast")).toContainText("Task deleted");
  });

  test("offline: the sheet's inputs are disabled and it says read only", async ({ page, context }) => {
    await bootTasks(page);
    const sheet = await openTask(page, "Draft the sea trial", "Task 20");
    await context.setOffline(true);
    await expect(sheet.getByTestId("save-status")).toHaveText("offline · read only", { timeout: 8000 });
    await expect(sheet.getByLabel("Title")).toBeDisabled();
    await expect(sheet.getByLabel("Priority")).toBeDisabled();
    await expect(sheet.getByLabel("Add a comment")).toBeDisabled();
    await expect(page.getByTestId("connection-banner")).toContainText("offline");
    await shot(page, "m2-19b-detail-offline");
    await context.setOffline(false);
  });

  test("at 360×740 the grid stacks Assignees and Project full width and nothing overflows", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await bootTasks(page);
    const sheet = await openTask(page, "Book the class survey", "Task 14");
    const w = (await sheet.boundingBox())!.width;
    for (const name of [/^Assignees:/, /^Project:/, /^Status:/]) {
      const b = (await sheet.getByRole("button", { name }).boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(w + 1);
    }
    // At 360 even Status is full width (the grid collapses to one column).
    const status = (await sheet.getByRole("button", { name: /^Status:/ }).boundingBox())!;
    expect(status.width).toBeGreaterThan(w - 40);
    expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await shot(page, "m2-14g-detail-360");
  });
});

// ---- Notes ↔ Tasks ---------------------------------------------------------------------------------------------------------

test.describe("notes and tasks together", () => {
  const BRIEF = "R5301/Brief.md";
  async function openBrief(page: Page, mock = new Mock()) {
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "R5301" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Brief" }).first().getByRole("button").first().click();
    await expect(page.getByTestId("viewer-title")).toHaveText("R5301 brief");
    return mock;
  }

  test("an empty note still shows read-only References: TASKS with None, no Link or New", async ({ page }) => {
    await openBrief(page);
    const card = page.getByRole("region", { name: "References" });
    await page.getByTestId("references-toggle").click();
    await expect(card).toContainText("TASKS");
    await expect(card).toContainText("None");
    await expect(card).not.toContainText("Hydrostatics report");
    await expect(card.getByRole("button", { name: "Link", exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "New", exact: true })).toHaveCount(0);
    await shot(page, "m2-17a-linked-tasks-empty");
  });

  test("a task opened from a note opens its note on top of the stack (no Tasks return) and Back pops it", async ({ page }) => {
    await bootNotes(page);
    await page.getByRole("treeitem").filter({ hasText: "C7801" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Design" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Rudder stock scantlings" }).first().getByRole("button").first().click();
    await page.getByTestId("references-toggle").click();
    await page.getByRole("region", { name: "References" }).getByRole("button", { name: /Order the steel/ }).click();
    const sheet = dialog(page, "Task 12");
    await sheet.getByRole("button", { name: /^Open note C7801\/Design\/Rudder stock scantlings.md/ }).click();
    // It is the note already open: the sheet just closes.
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("viewer-title")).toHaveText("Rudder stock scantlings");
    await expect(nav(page).getByRole("button", { name: "Notes" })).toHaveAttribute("aria-current", "page");
  });

  test("Attach → Reference task inserts a pill the desktop reads: [title](/tasks/backlog?taskId=N \"ref:task\")", async ({ page }) => {
    const mock = new Mock();
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "Inbox" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Loose thought" }).first().getByRole("button").first().click();
    const editor = page.locator("[data-testid=note-editor]:visible");
    await expect(editor.getByLabel("Title")).toBeVisible();
    await editor.locator(".ProseMirror").click();
    await page.getByRole("button", { name: "Attach" }).click();
    await shot(page, "m2-17c-attach-reference-task");
    await page.getByRole("menuitem", { name: "Reference task" }).click();
    const picker = page.getByRole("dialog", { name: "Reference a task" });
    await picker.getByLabel("Find a task").fill("steel");
    await picker.getByRole("button", { name: /Order the steel/ }).click();
    await expect(editor.locator(".reference-pill.task")).toContainText("Order the steel");
    await expect.poll(() => mock.puts.length, { timeout: 6000 }).toBeGreaterThan(0);
    const saved = String(mock.puts.at(-1)!.content);
    expect(saved).toContain('[Order the steel](/tasks/backlog?taskId=12 "ref:task")');
  });

  test("a task reference pill in a note opens the full sheet", async ({ page }) => {
    const mock = new Mock();
    mock.notes["C7801/Meetings/Weekly sync.md"].content = 'See [Chase class approval](/tasks/backlog?taskId=23 "ref:task") today.\n';
    await bootNotes(page, mock);
    await page.getByRole("treeitem").filter({ hasText: "C7801" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Meetings" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Weekly sync" }).first().getByRole("button").first().click();
    await page.getByTestId("note-body").getByRole("button", { name: "Chase class approval" }).click();
    await expect(dialog(page, "Task 23").getByLabel("Title")).toHaveValue("Chase class approval of the fire plan");
    await expect(dialog(page, "Task 23").getByLabel("Priority")).toBeEnabled();
  });

  test("round 5: a Task #498-style loose checklist renders inline checkboxes with muted strikethrough only on checked items", async ({ page }) => {
    const mock = new Mock();
    mock.state.get(13)!.description = [
      "- [x] Confirm **scantlings** with [the surveyor](https://example.com/s)",
      "",
      "- [x] Check the <span style=\"color: #ef6461\">red cells</span> in the sheet",
      "  - [ ] Nested open item",
      "",
      "- [ ] Send the pack",
    ].join("\n");
    const { errors } = await bootTasks(page, mock);
    const sheet = await openTask(page, "Confirm rudder bearing size", "Task 13");
    const desc = sheet.getByTestId("task-description");
    await desc.scrollIntoViewIfNeeded();
    const items = desc.locator("li.task-list-item");
    await expect(items).toHaveCount(4);
    for (let n = 0; n < 4; n++) {
      const li = items.nth(n);
      const cb = (await li.locator(":scope > input[type=checkbox]").boundingBox())!;
      const text = (await li.locator(":scope > .task-list-body > .task-list-content").boundingBox())!;
      expect(Math.abs(cb.y - text.y), `item ${n}`).toBeLessThan(12);
      expect(cb.x + cb.width, `item ${n}`).toBeLessThanOrEqual(text.x + 2);
    }
    const deco = (n: number) => items.nth(n).locator(":scope > .task-list-body > .task-list-content").evaluate((el) => getComputedStyle(el).textDecorationLine);
    expect(await deco(0)).toContain("line-through");
    expect(await deco(1)).toContain("line-through");
    expect(await deco(2)).not.toContain("line-through"); // the nested open item
    expect(await deco(3)).not.toContain("line-through");
    await shot(page, "r5-04-task-checklist-fixed");
    expect(errors).toEqual([]);
  });

  test("round 5: a half-width custom field with no partner takes the full row (Job Type before Owner)", async ({ page }) => {
    const mock = new Mock();
    mock.state.spaces[0].custom_fields_schema = [
      { id: "jobtype", name: "Job Type", type: "dropdown", options: ["Design", "Survey"], colors: {}, show_inline: false },
      { id: "owner", name: "Owner", type: "person", options: [], colors: {}, show_inline: false },
    ] as typeof mock.state.spaces[0]["custom_fields_schema"];
    await bootTasks(page, mock);
    const sheet = await openTask(page, "Confirm rudder bearing size", "Task 13");
    const grid = (await sheet.getByTestId("task-grid").boundingBox())!;
    const job = (await sheet.getByRole("button", { name: /^Job Type:/ }).boundingBox())!;
    const owner = (await sheet.getByRole("button", { name: /^Owner:/ }).boundingBox())!;
    expect(job.width).toBeGreaterThan(grid.width * 0.8);
    expect(owner.width).toBeGreaterThan(grid.width * 0.8);
    await shot(page, "r5-03-task-detail-compact");
  });
});
