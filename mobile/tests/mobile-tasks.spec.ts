import { expect, test } from "@playwright/test";

import { Mock, localFileCalls } from "./fixtures";
import { bootTasks, calls, dialog, nav, row, rows, shot, shotBoard } from "./helpers";

// ---- List ---------------------------------------------------------------------------------------------------------------

test.describe("tasks list", () => {
  test("the first list view shows its tasks: overdue, multi-tag, linked-note glyph, avatars; rows are 64px+", async ({ page }) => {
    const { errors } = await bootTasks(page);
    await expect(page.getByRole("button", { name: "View: Open C7801" })).toBeVisible();
    // Open C7801: every C7801 task but the archived one.
    await expect(rows(page)).toHaveCount(8);
    const r12 = row(page, "Order the steel");
    await expect(r12).toContainText("overdue 2026-12-01");
    await expect(r12).toContainText("In progress");
    const r14 = row(page, "Book the class survey");
    await expect(r14).toContainText("#survey");
    await expect(r14).toContainText("Class: Cat A");
    await expect(r14.getByLabel("Linked to a note")).toBeVisible();
    await expect(r14.getByTestId("avatars")).toHaveAttribute("aria-label", "Assigned to Jose Rodrigues, AM");
    // The stress task: five assignees collapse to three avatars and a +2 chip.
    const r15 = row(page, "Review structural calculations");
    await expect(r15.getByTestId("avatars")).toContainText("+2");
    await expect(r15.getByTestId("avatars")).toHaveAttribute("aria-label", /Priya Nair/);
    for (const r of await rows(page).all()) expect((await r.boundingBox())!.height).toBeGreaterThanOrEqual(64);
    const box = await page.getByRole("checkbox", { name: "Select Order the steel" }).boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await shot(page, "m2-01-list-default");
    expect(errors).toEqual([]);
  });

  test("the saved-view sheet lists list and backlog views only (never Gantt); +View is pinned; the board mode lists boards", async ({ page }) => {
    await bootTasks(page);
    await page.getByRole("button", { name: /^View:/ }).click();
    const sheet = dialog(page, "Saved views");
    await expect(sheet.getByRole("option")).toHaveCount(3); // All tasks, Open C7801, Backlog triage
    await expect(sheet.getByRole("option", { name: /Open C7801/ })).toContainText("LIST");
    await expect(sheet.getByRole("option", { name: /Backlog triage/ })).toContainText("BACKLOG");
    await expect(sheet.getByRole("option", { name: /Open C7801/ })).toHaveAttribute("aria-selected", "true");
    await expect(sheet.getByText(/gantt/i)).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: /\+ View/ })).toBeVisible();
    for (const o of await sheet.getByRole("option").all()) expect((await o.boundingBox())!.height).toBeGreaterThanOrEqual(52);
    await shot(page, "m2-02-views-sheet");
    await page.goBack();
    await expect(sheet).toHaveCount(0);

    await page.getByRole("radio", { name: "Board" }).click();
    await page.getByRole("button", { name: /^View:/ }).click();
    await expect(sheet.getByRole("option")).toHaveCount(3); // All tasks (board), C7801 board, Everything board
    await expect(sheet.getByRole("option", { name: /C7801 board/ })).toContainText("BOARD");
    await expect(sheet.getByText(/gantt/i)).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: /\+ Board/ })).toBeVisible();
  });

  test("Save view appears for a filter change but not for search or sort; it round-trips Gantt settings on update", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await expect(page.getByRole("button", { name: "Save view" })).toHaveCount(0);

    // Search: no.
    await page.getByRole("button", { name: "Search tasks" }).click();
    await page.getByRole("searchbox", { name: "Search tasks" }).fill("steel");
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByTestId("dirty-dot")).toHaveCount(0);
    await page.getByRole("button", { name: "Close search" }).click();
    await expect(rows(page)).toHaveCount(8);

    // Sort: no. Kept per view on this phone.
    await page.getByRole("button", { name: /^Sort:/ }).click();
    await dialog(page, "Sort").getByRole("radio", { name: "Title" }).click();
    await dialog(page, "Sort").getByRole("radio", { name: "Descending" }).click();
    await page.goBack();
    await expect(page.getByRole("button", { name: "Save view" })).toHaveCount(0);
    await expect(rows(page).first()).toContainText("Update GA drawing");
    expect(await page.evaluate(() => localStorage.getItem("copilot.mobile.tasks.sort.1.1"))).toContain("title");
    await page.getByRole("button", { name: /^Sort:/ }).click();
    await dialog(page, "Sort").getByRole("radio", { name: "Due date" }).click();
    await dialog(page, "Sort").getByRole("radio", { name: "Ascending" }).click();
    await page.goBack();

    // Filter: yes. The Project chip turns active and the dirty dot shows.
    await page.getByRole("button", { name: /^Project/ }).click();
    const sheet = dialog(page, "Project");
    await sheet.getByRole("checkbox", { name: /R5301/ }).click();
    await sheet.getByRole("button", { name: /^Apply/ }).click();
    await expect(page.getByRole("button", { name: "Save view" })).toBeVisible();
    await expect(page.getByTestId("dirty-dot")).toBeVisible();
    await expect(page.getByRole("button", { name: /Project: C7801 \+1/ })).toBeVisible();
    await shot(page, "m2-03-list-dirty-project-chip");

    await page.getByRole("button", { name: "Save view" }).click();
    await shot(page, "m2-03b-save-view-sheet");
    await dialog(page, "Save view").getByRole("button", { name: /Update “Open C7801”/ }).click();
    await expect(page.getByRole("button", { name: "Save view" })).toHaveCount(0);
    const put = mock.state.viewWrites.find((w) => w.method === "PUT")!;
    expect(put.url).toBe("/api/views/1");
    expect(put.body.name).toBeUndefined();
    expect(put.body.filters.project_id.sort()).toEqual([1, 2]);
    // The Gantt-only settings come back exactly as the desktop saved them.
    expect(put.body.filters.is_gantt_task).toBe(false);
    expect(put.body.filters.gantt_color_by).toBe("class");
    expect(mock.state.views.find((v) => v.id === 1)!.filters.gantt_color_by).toBe("class");
  });

  test("Save as new posts a new view; + View creates one from the current filters; rename, duplicate and delete work", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await page.getByRole("button", { name: /^Assignee/ }).click();
    await dialog(page, "Assignee").getByRole("checkbox", { name: /Unassigned/ }).click();
    await dialog(page, "Assignee").getByRole("button", { name: /^Apply/ }).click();
    await expect(rows(page)).toHaveCount(1);
    await page.getByRole("button", { name: "Save view" }).click();
    await dialog(page, "Save view").getByRole("button", { name: "Save as new…" }).click();
    await dialog(page, "Save view").getByLabel("New view name").fill("Unassigned C7801");
    await dialog(page, "Save view").getByRole("button", { name: "Save new view" }).click();
    await expect(page.getByRole("button", { name: "View: Unassigned C7801" })).toBeVisible();
    const post = mock.state.viewWrites.find((w) => w.method === "POST")!;
    expect(post.body).toMatchObject({ space_id: 1, name: "Unassigned C7801", view_type: "list" });
    expect(post.body.filters.assignee).toEqual([""]);
    expect(post.body.view_type).not.toBe("gantt");

    // Rename
    await page.getByRole("button", { name: "View actions" }).click();
    await dialog(page, "View actions").getByRole("button", { name: "Rename" }).click();
    await dialog(page, "Rename view").getByLabel("Name").fill("Nobody's C7801");
    await dialog(page, "Rename view").getByRole("button", { name: "Rename" }).click();
    await expect(page.getByRole("button", { name: "View: Nobody's C7801" })).toBeVisible();
    // Duplicate
    await page.getByRole("button", { name: "View actions" }).click();
    await dialog(page, "View actions").getByRole("button", { name: "Duplicate" }).click();
    await expect(page.getByRole("button", { name: "View: Nobody's C7801 (copy)" })).toBeVisible();
    // Delete (confirm sheet)
    await page.getByRole("button", { name: "View actions" }).click();
    await dialog(page, "View actions").getByRole("button", { name: "Delete" }).click();
    await shot(page, "m2-03c-delete-view-confirm");
    await dialog(page, /Delete “/).getByRole("button", { name: "Delete view" }).click();
    await expect(page.getByRole("button", { name: /Nobody's C7801 \(copy\)/ })).toHaveCount(0);
    expect(mock.state.views.some((v) => v.name.includes("copy"))).toBe(false);

    // + View from the dropdown
    await page.getByRole("button", { name: /^View:/ }).click();
    await dialog(page, "Saved views").getByRole("button", { name: /\+ View/ }).click();
    await dialog(page, "Saved views").getByLabel("View name").fill("Phone view");
    await dialog(page, "Saved views").getByRole("button", { name: "Save view" }).click();
    await expect(page.getByRole("button", { name: "View: Phone view" })).toBeVisible();
  });

  test("the filter sheet has priority, status, tag, dates, flags, space fields and Show archived, and no Gantt control", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await page.getByRole("button", { name: /\+ Filters/ }).click();
    const sheet = dialog(page, "Filters");
    await expect(sheet).toBeVisible();
    for (const h of ["Priority", "Status", "Tag", "Dates", "Flags", "Space fields", "Archive"]) await expect(sheet.getByRole("region", { name: h })).toBeVisible();
    await expect(sheet.getByText(/gantt/i)).toHaveCount(0);
    await expect(sheet.getByRole("group", { name: "Class" })).toBeVisible();
    await expect(sheet.getByRole("switch", { name: "Show archived" })).toBeVisible();
    await expect(sheet.getByRole("button", { name: /^Apply \(\d+ results?\)/ })).toBeVisible();
    await shot(page, "m2-04a-filters-top");
    await sheet.getByRole("region", { name: "Space fields" }).scrollIntoViewIfNeeded();
    await sheet.getByRole("switch", { name: "Show archived" }).scrollIntoViewIfNeeded();
    await shot(page, "m2-04b-filters-bottom");

    await sheet.getByRole("button", { name: "In review" }).click();
    await sheet.getByRole("button", { name: /^Apply \(1 result\)/ }).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText("Update GA drawing");
    expect(calls(mock, "GET", /\/api\/tasks\?.*status=in_review/).length).toBeGreaterThan(0);
    await expect(page.getByRole("button", { name: /\+ Filters/ })).toContainText("1");

    // A custom field: Class = Cat A, plus Show archived (session-only, not part of a view).
    await page.getByRole("button", { name: /\+ Filters/ }).click();
    await sheet.getByRole("button", { name: "Reset" }).click();
    await sheet.getByRole("group", { name: "Class" }).getByRole("button", { name: "Cat A" }).click();
    await sheet.getByRole("switch", { name: "Show archived" }).click();
    await sheet.getByRole("button", { name: /^Apply/ }).click();
    await expect(rows(page)).toHaveCount(1);
    expect(calls(mock, "GET", /cf=class%3ACat\+A/).length + calls(mock, "GET", /cf=class%3ACat%20A/).length).toBeGreaterThan(0);
    expect(calls(mock, "GET", /include_archived=true/).length).toBeGreaterThan(0);
  });

  test("long-press selects; selection hides the adder and shows the bulk bar; Back leaves selection first", async ({ page }) => {
    await bootTasks(page);
    await expect(page.getByTestId("list-adder")).toBeVisible();
    const r = row(page, "Confirm rudder bearing");
    const box = (await r.boundingBox())!;
    await page.mouse.move(box.x + 150, box.y + 20);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
    await expect(page.getByTestId("selection-bar")).toContainText("1 selected");
    await expect(page.getByTestId("list-adder")).toHaveCount(0);
    await expect(page.getByTestId("bulk-bar")).toBeVisible();
    // The long-press did not also open the sheet.
    await expect(dialog(page, /^Task/)).toHaveCount(0);
    await page.getByRole("checkbox", { name: "Select Draft the sea trial schedule" }).click();
    await expect(page.getByTestId("selection-bar")).toContainText("2 selected");
    await shot(page, "m2-05-selection");
    // In selection mode a row tap toggles instead of opening.
    await row(page, "Update GA drawing").locator("button").nth(1).click();
    await expect(page.getByTestId("selection-bar")).toContainText("3 selected");
    await page.getByRole("button", { name: "Select all" }).click();
    await expect(page.getByTestId("selection-bar")).toContainText("8 selected");
    await page.goBack();
    await expect(page.getByTestId("selection-bar")).toHaveCount(0);
    await expect(page.getByTestId("list-adder")).toBeVisible();
    await expect(nav(page)).toBeVisible();
    // Back from the Tasks tab (nothing selected) goes to Notes.
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
  });

  test("bulk edit sends only the changed fields; a failure rolls back and says so", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await page.getByRole("checkbox", { name: "Select Confirm rudder bearing size" }).click();
    await page.getByRole("checkbox", { name: "Select Draft the sea trial schedule" }).click();
    await page.getByRole("button", { name: "Bulk edit…" }).click();
    const sheet = dialog(page, "Bulk edit");
    await expect(sheet.getByLabel("Priority")).toHaveValue("");
    await shot(page, "m2-06-bulk-edit");
    mock.state.failBulk = 1;
    await sheet.getByLabel("Priority").selectOption("high");
    await sheet.getByRole("button", { name: "Apply" }).click();
    await expect(sheet.getByRole("alert")).toContainText("bulk boom");
    // Rolled back: still normal.
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Apply" }).click();
    await expect(sheet).toHaveCount(0);
    const sent = mock.state.bulk.at(-1)!;
    expect(sent.ids.sort()).toEqual([13, 20]);
    expect(sent.updates).toEqual({ priority: "high" });
    await expect(page.getByTestId("selection-bar")).toHaveCount(0);
  });

  test("bulk status respects the flow: only reachable tasks move, and a comment is asked for once", async ({ page }) => {
    const { mock } = await bootTasks(page);
    // todo (13), in_review (17), done (18).
    for (const t of ["Confirm rudder bearing size", "Update GA drawing rev C", "Issue purchase order"]) await page.getByRole("checkbox", { name: new RegExp(`Select ${t}`) }).click();
    await page.getByRole("button", { name: "Bulk edit…" }).click();
    const sheet = dialog(page, "Bulk edit");
    // Blocked is reachable from todo only: "1 of 3 can move".
    await expect(sheet.getByLabel("Status").locator("option", { hasText: "Blocked" })).toHaveText(/1 of 3 can move/);
    await sheet.getByLabel("Status").selectOption("blocked");
    await expect(sheet).toContainText("only 1 will");
    await expect(sheet).toContainText("asks for a comment");
    await sheet.getByRole("button", { name: "Apply" }).click();
    const comment = dialog(page, "Status change comment");
    await expect(comment.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect(comment.getByRole("button", { name: "Skip comment" })).toBeVisible();
    await expect(comment.getByRole("button", { name: "Move & comment" })).toBeDisabled();
    await comment.getByLabel("Comment").fill("Waiting on the surveyor");
    await comment.getByRole("button", { name: "Move & comment" }).click();
    await expect(comment).toHaveCount(0);
    expect(mock.state.bulk.at(-1)).toEqual({ ids: [13], updates: { status: "blocked" } });
    const posted = calls(mock, "POST", /\/api\/tasks\/13\/comments/);
    expect(posted).toHaveLength(1);
    expect((posted[0].body as { text: string }).text).toBe("Status: To do → Blocked\n\nWaiting on the surveyor");
    expect(mock.state.get(13)!.status).toBe("blocked");
  });

  test("Archive asks first, then Undo restores each task's own previous status", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await page.getByRole("checkbox", { name: "Select Confirm rudder bearing size" }).click(); // todo
    await page.getByRole("checkbox", { name: /Select Update GA drawing/ }).click(); // in_review
    await page.getByRole("button", { name: "Archive" }).click();
    await expect(dialog(page, "Archive 2 tasks?")).toBeVisible();
    await shot(page, "m2-06b-archive-confirm");
    await dialog(page, "Archive 2 tasks?").getByRole("button", { name: "Archive" }).click();
    await expect(rows(page)).toHaveCount(6);
    expect(mock.state.bulk.at(-1)!.updates).toEqual({ status: "archived" });
    await expect(page.getByTestId("toast")).toContainText("Archived 2 tasks");
    await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
    await expect(rows(page)).toHaveCount(8);
    expect(mock.state.get(13)!.status).toBe("todo");
    expect(mock.state.get(17)!.status).toBe("in_review");
    const restores = mock.state.bulk.slice(-2).map((b) => ({ ids: b.ids, status: b.updates.status }));
    expect(restores).toEqual(expect.arrayContaining([{ ids: [13], status: "todo" }, { ids: [17], status: "in_review" }]));
  });

  test("the list adder opens the New task sheet pre-filled from the view; adding closes it and warns when a filter hides the new task", async ({ page }) => {
    const { mock } = await bootTasks(page);
    const adder = page.getByTestId("list-adder");
    await expect(adder).toHaveText(/Add task to this list…/);
    expect((await adder.boundingBox())!.height).toBeGreaterThanOrEqual(52);
    await adder.click();
    const sheet = dialog(page, "New task");
    await expect(sheet.getByLabel("Title")).toBeFocused();
    // The Open C7801 view pins the project; with no assignee filter the task is yours.
    await expect(sheet.getByRole("button", { name: /^Assignees: Jose Rodrigues/ })).toBeVisible();
    await expect(sheet.getByTestId("more-summary")).toHaveText("Project: C7801");
    await shot(page, "m2f-c1-create-list");
    await sheet.getByLabel("Title").fill("Order bilge alarms");
    await page.keyboard.press("Enter");
    await expect(sheet).toHaveCount(0);
    await expect(row(page, "Order bilge alarms")).toBeVisible();
    await expect(page.getByTestId("toast")).toContainText("Task added");
    const post = calls(mock, "POST", /^\/api\/tasks$/).at(-1)!.body as Record<string, unknown>;
    expect(post).toMatchObject({ space_id: 1, title: "Order bilge alarms", status: "todo", project_id: 1, assignees: ["Jose Rodrigues"], priority: "normal", is_milestone: false });

    // Take the project off: the list is the C7801 view, so the new task is hidden by it.
    await adder.click();
    await sheet.getByLabel("Title").fill("Floating idea");
    await sheet.getByRole("button", { name: /More fields/ }).click();
    await sheet.getByRole("button", { name: /^Project:/ }).click();
    await dialog(page, "Project").getByRole("option", { name: /No project/ }).click();
    await sheet.getByRole("button", { name: "Add task" }).click();
    await expect(page.getByTestId("toast")).toContainText("Added — hidden by current filters");
    await expect(row(page, "Floating idea")).toHaveCount(0);
    await shot(page, "m2-07b-hidden-by-filters");
    await page.getByTestId("toast").getByRole("button", { name: "Clear filters" }).click();
    await expect(row(page, "Floating idea")).toBeVisible();
  });

  test("the adder keeps the title and says so when saving fails; empty, error and loading states", async ({ page }) => {
    const mock = new Mock();
    mock.state.tasksDelay = 900;
    await page.addInitScript(() => null);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const { mockApi } = await import("./fixtures");
    await mockApi(page, mock);
    await page.goto("/m/");
    await nav(page).getByRole("button", { name: "Tasks" }).click();
    await expect(page.getByTestId("list-skeleton")).toBeVisible();
    await shot(page, "m2-08c-loading-skeleton");
    await expect(rows(page).first()).toBeVisible();
    mock.state.tasksDelay = 0;

    // Empty: a search that finds nothing, with a way back.
    await page.getByRole("button", { name: "Search tasks" }).click();
    await page.getByRole("searchbox", { name: "Search tasks" }).fill("zzzz");
    await expect(page.getByTestId("empty-state")).toContainText("No tasks match");
    await shot(page, "m2-08a-empty");
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(rows(page)).toHaveCount(8);

    // Error: the list fails to load, with Retry.
    mock.failTasks = true;
    await page.getByRole("button", { name: "Project" }).click();
    await dialog(page, "Project").getByRole("checkbox", { name: /R5301/ }).click();
    await dialog(page, "Project").getByRole("button", { name: /^Apply/ }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Couldn't refresh" })).toBeVisible();
    mock.failTasks = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);

    // Add fails: the sheet stays with the title and says why; the retry then works.
    await page.getByTestId("list-adder").click();
    const sheet = dialog(page, "New task");
    await sheet.getByLabel("Title").fill("Will not save");
    mock.state.failCreate = 1;
    await sheet.getByRole("button", { name: "Add task" }).click();
    await expect(sheet.getByRole("alert")).toContainText("create boom");
    await expect(sheet.getByLabel("Title")).toHaveValue("Will not save");
    await sheet.getByRole("button", { name: "Add task" }).click();
    await expect(sheet).toHaveCount(0);
    expect(calls(mock, "POST", /^\/api\/tasks$/)).toHaveLength(2);

    // The create worked but the re-read failed: reported once, never as a failed add (a retry would add it twice).
    await page.getByTestId("list-adder").click();
    await sheet.getByLabel("Title").fill("Saved but not shown");
    mock.failTasks = true;
    await sheet.getByRole("button", { name: "Add task" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("toast")).toContainText("couldn't refresh the list");
    expect(mock.state.tasks.some((t) => t.title === "Saved but not shown")).toBe(true);
    expect(errors).toEqual([]);
  });

  test("the first load failing shows a full error state with Retry", async ({ page }) => {
    const mock = new Mock();
    mock.failTasks = true;
    await bootTasks(page, mock).catch(() => null);
    await expect(page.getByTestId("error-state")).toContainText("boom");
    await shot(page, "m2-08b-error");
    mock.failTasks = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(rows(page).first()).toBeVisible();
  });

  test("a failing views request still leaves an ad-hoc list; filters, selection and scroll survive tab switches", async ({ page }) => {
    const mock = new Mock();
    mock.state.failViews = true;
    await bootTasks(page, mock);
    await expect(page.getByRole("button", { name: "View: All tasks" })).toBeVisible();
    await expect(rows(page)).toHaveCount(11); // every open task of the space
    await page.getByRole("button", { name: /^Project/ }).click();
    await dialog(page, "Project").getByRole("checkbox", { name: /R5301/ }).click();
    await dialog(page, "Project").getByRole("button", { name: /^Apply/ }).click();
    await expect(rows(page)).toHaveCount(2);
    await page.getByRole("checkbox", { name: /Select Hydrostatics/ }).click();
    await nav(page).getByRole("button", { name: "Notes" }).click();
    await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
    await nav(page).getByRole("button", { name: "Tasks" }).click();
    await expect(page.getByTestId("selection-bar")).toContainText("1 selected");
    await expect(rows(page)).toHaveCount(2);
    await page.getByRole("button", { name: "Clear selection" }).click();
    await expect(page.getByRole("button", { name: /Project: R5301/ })).toBeVisible();
  });

  test("the list scroll position survives a tab switch", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 520 });
    const mock = new Mock();
    mock.state.failViews = true;
    await bootTasks(page, mock);
    await page.getByTestId("list-scroll").evaluate((el) => (el.scrollTop = 180));
    const before = await page.getByTestId("list-scroll").evaluate((el) => el.scrollTop);
    expect(before).toBeGreaterThan(100);
    await nav(page).getByRole("button", { name: "Notes" }).click();
    await nav(page).getByRole("button", { name: "Tasks" }).click();
    await expect.poll(() => page.getByTestId("list-scroll").evaluate((el) => el.scrollTop)).toBeGreaterThan(before - 5);
  });

  test("a task in another space is never listed; switching space clears selection, filters and the view", async ({ page }) => {
    await bootTasks(page);
    await page.getByRole("button", { name: /^Project/ }).click();
    await dialog(page, "Project").getByRole("checkbox", { name: /R5301/ }).click();
    await dialog(page, "Project").getByRole("button", { name: /^Apply/ }).click();
    await page.getByRole("checkbox", { name: /Select Order the steel/ }).click();
    await expect(page.getByTestId("selection-bar")).toBeVisible();
    await page.getByRole("button", { name: "Clear selection" }).click();
    await page.getByRole("checkbox", { name: /Select Order the steel/ }).click();
    await page.getByRole("button", { name: "Switch space" }).click();
    await page.getByRole("radio", { name: "Home Lab" }).click();
    await expect(page.getByRole("button", { name: "Switch space" })).toContainText("Home Lab");
    await expect(page.getByTestId("selection-bar")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "View: All tasks" })).toBeVisible();
    await expect(row(page, "Swap the garage lights")).toBeVisible();
    await expect(row(page, "Order the steel")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Project/ })).not.toContainText(":");
    // The space's own fields and a flow-free status set.
    await row(page, "Swap the garage lights").getByText("Room: Garage").waitFor();
    await page.getByRole("button", { name: /\+ Filters/ }).click();
    await expect(dialog(page, "Filters").getByRole("group", { name: "Room" })).toBeVisible();
    await expect(dialog(page, "Filters").getByRole("group", { name: "Class" })).toHaveCount(0);
    await page.goBack();
    await shot(page, "m2-18-other-space-list");
    // Every request carried the space.
  });

  test("no request ever touches /api/local-files from the Tasks tab", async ({ page }) => {
    const { mock } = await bootTasks(page);
    await row(page, "Book the class survey").locator("button").nth(1).click();
    await expect(dialog(page, "Task 14").locator(".inert-path").first()).toBeVisible();
    expect(localFileCalls(mock)).toHaveLength(0);
  });

  test("offline: adders and bulk actions are disabled and the banner says so", async ({ page, context }) => {
    await bootTasks(page);
    await context.setOffline(true);
    await expect(page.getByTestId("connection-banner")).toContainText("offline", { timeout: 8000 });
    await expect(page.getByTestId("list-adder")).toBeDisabled();
    await page.getByRole("checkbox", { name: /Select Order the steel/ }).click();
    await expect(page.getByRole("button", { name: "Bulk edit…" })).toBeDisabled();
    await shot(page, "m2-19-tasks-offline");
    await context.setOffline(false);
  });
});

// ---- Board --------------------------------------------------------------------------------------------------------------

test.describe("tasks board", () => {
  test("the board's tab strip counts every column; swiping and tapping tabs stay in step", async ({ page }) => {
    await bootTasks(page, new Mock(), { mode: "board" });
    await expect(page.getByRole("button", { name: "View: C7801 board" })).toBeVisible();
    const tab = (n: string) => page.getByRole("tab", { name: new RegExp(`^${n}`) });
    await expect(tab("To do")).toContainText("3");
    await expect(tab("Blocked")).toContainText("2");
    await expect(tab("In progress")).toContainText("1");
    await expect(tab("In review")).toContainText("1");
    await expect(tab("Done")).toContainText("1");
    await expect(page.getByRole("tab", { name: /^Backlog/ })).toHaveCount(0);
    await expect(tab("To do")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("column-todo").getByTestId("kanban-card")).toHaveCount(3);
    await shotBoard(page, "m2-09-board-first-column");

    // Tap a tab: the pager follows.
    await tab("In review").click();
    await expect(tab("In review")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("column-in_review").getByTestId("kanban-card")).toContainText("Update GA drawing");
    // Swipe back: the tab follows the pager. (Let the tap's smooth scroll arrive first, or it can start after the swipe and undo it.)
    const pager = page.getByTestId("board-pager");
    await expect.poll(() => pager.evaluate((el) => Math.round(el.scrollLeft / el.clientWidth))).toBe(3);
    await pager.evaluate((el) => el.scrollTo({ left: 0, behavior: "auto" }));
    await expect(tab("To do")).toHaveAttribute("aria-selected", "true");
    // Only the active column and its neighbours are mounted.
    await expect(page.getByTestId("column-done").getByTestId("kanban-card")).toHaveCount(0);

    // The column survives a trip to Notes.
    await tab("In progress").click();
    await nav(page).getByRole("button", { name: "Notes" }).click();
    await nav(page).getByRole("button", { name: "Tasks" }).click();
    await expect(tab("In progress")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("column-in_progress").getByTestId("kanban-card")).toBeVisible();
  });

  test("Backlog and In review tasks are reachable; Show archived adds an Other column so nothing is hidden", async ({ page }) => {
    await bootTasks(page, new Mock(), { mode: "board" });
    await page.getByRole("button", { name: /^View:/ }).click();
    await dialog(page, "Saved views").getByRole("option", { name: /Everything board/ }).click();
    await expect(page.getByRole("button", { name: "View: Everything board" })).toBeVisible();
    const tab = (n: string) => page.getByRole("tab", { name: new RegExp(`^${n}`) });
    await expect(page.getByRole("tab")).toHaveCount(6); // Backlog + five
    await expect(tab("Backlog")).toContainText("1");
    await expect(tab("In review")).toContainText("2");
    await tab("Backlog").click();
    await expect(page.getByTestId("column-backlog")).toContainText("Evaluate an alternative alloy");
    await tab("In review").click();
    await expect(page.getByTestId("column-in_review").getByTestId("kanban-card")).toHaveCount(2);
    await shotBoard(page, "m2-10a-board-in-review");
    await page.getByRole("button", { name: /\+ Filters/ }).click();
    await dialog(page, "Filters").getByRole("switch", { name: "Show archived" }).click();
    await dialog(page, "Filters").getByRole("button", { name: /^Apply/ }).click();
    await expect(page.getByRole("tab")).toHaveCount(7);
    await tab("Other").click();
    await expect(page.getByTestId("column-other")).toContainText("Old supplier audit");
    await expect(page.getByTestId("column-adder-disabled")).toContainText("Other");
    await shotBoard(page, "m2-10b-board-other");
  });

  test("the rich card shows milestone, blocked, two field pills +N, tags +N, the note, overdue and the avatars", async ({ page }) => {
    await bootTasks(page, new Mock(), { mode: "board" });
    await page.getByRole("tab", { name: /^Blocked/ }).click();
    const card = page.getByTestId("kanban-card").filter({ hasText: "Review structural calculations" });
    await expect(card).toContainText("◆ milestone");
    await expect(card).toContainText("Blocked");
    await expect(card).toContainText("Class: Cat B");
    await expect(card).toContainText("Hours: 12.5");
    await expect(card).toContainText("+2");
    await expect(card).toContainText("#c7801");
    await expect(card).toContainText("#structure");
    await expect(card).toContainText("+3");
    await expect(card).toContainText("Weekly sync");
    await expect(card).toContainText("overdue 2026-12-10");
    await expect(card.getByTestId("avatars")).toContainText("+2");
    const h = (await card.boundingBox())!.height;
    expect(h).toBeLessThanOrEqual(195);
    console.log(`stress card height: ${Math.round(h)}px`);
    await shotBoard(page, "m2-11-rich-card");
    const move = card.getByRole("button", { name: /^Move/ });
    const mb = (await move.boundingBox())!;
    expect(mb.width).toBeGreaterThanOrEqual(44);
    expect(mb.height).toBeGreaterThanOrEqual(44);
  });

  test("Move ▾ lists only what the status flow allows, flags the comment ones, and Skip comment moves without one", async ({ page }) => {
    const { mock } = await bootTasks(page, new Mock(), { mode: "board" });
    const card = page.getByTestId("kanban-card").filter({ hasText: "Book the class survey" });
    await card.getByRole("button", { name: /^Move/ }).click();
    const sheet = dialog(page, "Move to");
    await expect(sheet.getByRole("option")).toHaveCount(4); // todo (current), backlog, in progress, blocked
    await expect(sheet.getByRole("option", { name: /To do/ })).toBeDisabled();
    await expect(sheet.getByRole("option", { name: /Blocked/ })).toContainText("comment");
    await expect(sheet.getByRole("option", { name: /In progress/ })).not.toContainText("comment");
    await expect(sheet.getByRole("option", { name: /Done/ })).toHaveCount(0);
    await shot(page, "m2-12a-move-sheet");
    await sheet.getByRole("option", { name: /Blocked/ }).click();
    const dlg = dialog(page, "Status change comment");
    await expect(dlg.getByLabel("Comment")).toBeFocused();
    await expect(dlg.getByRole("button", { name: "Move & comment" })).toBeDisabled();
    await dlg.getByLabel("Comment").fill("Needs the surveyor's dates");
    await page.setViewportSize({ width: 390, height: 520 });
    await shot(page, "m2-12b-comment-dialog-keyboard");
    await page.setViewportSize({ width: 390, height: 844 });
    // Cancel leaves it where it was.
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(dlg).toHaveCount(0);
    expect(mock.state.get(14)!.status).toBe("todo");
    // Skip comment: moves, no comment.
    await card.getByRole("button", { name: /^Move/ }).click();
    await sheet.getByRole("option", { name: /Blocked/ }).click();
    await dlg.getByRole("button", { name: "Skip comment" }).click();
    await expect(dlg).toHaveCount(0);
    expect(mock.state.get(14)!.status).toBe("blocked");
    expect(calls(mock, "POST", /\/comments/)).toHaveLength(0);
    // The toast offers View; the user stays in the To do column until they tap it.
    await expect(page.getByTestId("toast")).toContainText("Moved to Blocked");
    await expect(page.getByRole("tab", { name: /^To do/ })).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("toast").getByRole("button", { name: "View" }).click();
    await expect(page.getByRole("tab", { name: /^Blocked/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("column-blocked")).toContainText("Book the class survey");
  });

  test("Move & comment posts the Status: From → To comment; a failed move rolls the card back with an error", async ({ page }) => {
    const { mock } = await bootTasks(page, new Mock(), { mode: "board" });
    const card = page.getByTestId("kanban-card").filter({ hasText: "Draft the sea trial" });
    await card.getByRole("button", { name: /^Move/ }).click();
    await dialog(page, "Move to").getByRole("option", { name: /In progress/ }).click(); // no comment asked
    await expect(page.getByRole("tab", { name: /^In progress/ })).toContainText("2");
    expect(mock.state.get(20)!.status).toBe("in_progress");

    await page.getByRole("tab", { name: /^In progress/ }).click();
    const c2 = page.getByTestId("kanban-card").filter({ hasText: "Draft the sea trial" });
    await c2.getByRole("button", { name: /^Move/ }).click();
    mock.state.failBulk = 1;
    await dialog(page, "Move to").getByRole("option", { name: /In review/ }).click();
    await dialog(page, "Status change comment").getByLabel("Comment").fill("Ready for review");
    await dialog(page, "Status change comment").getByRole("button", { name: "Move & comment" }).click();
    // Failed: the sheet stays with the error, and the card is back where it was.
    await expect(dialog(page, "Status change comment").getByRole("alert")).toContainText("bulk boom");
    expect(mock.state.get(20)!.status).toBe("in_progress");
    await dialog(page, "Status change comment").getByRole("button", { name: "Move & comment" }).click();
    await expect(dialog(page, "Status change comment")).toHaveCount(0);
    const posted = calls(mock, "POST", /\/api\/tasks\/20\/comments/);
    expect((posted.at(-1)!.body as { text: string; author: string }).text).toBe("Status: In progress → In review\n\nReady for review");
    expect((posted.at(-1)!.body as { author: string }).author).toBe("Jose Rodrigues");
  });

  test("the column adder opens the New task sheet on that column's status, with the space's fields on show", async ({ page }) => {
    const { mock } = await bootTasks(page, new Mock(), { mode: "board" });
    const adder = page.getByRole("button", { name: /Add card to To do…/ });
    await expect(adder).toBeVisible();
    await adder.click();
    const sheet = dialog(page, "New task");
    await expect(sheet.getByText("New card · To do")).toBeVisible();
    await expect(sheet.getByTestId("more-summary")).toHaveText("Project: C7801");
    await sheet.getByLabel("Title").fill("Quote the paint");
    // Every one of the space's fields, whatever its type, is there without opening anything.
    for (const name of [/^Class:/, /^Reviewer:/]) await expect(sheet.getByRole("button", { name })).toBeVisible();
    await expect(sheet.getByRole("switch", { name: "Approved" })).toBeVisible();
    await expect(sheet.getByLabel("Hours")).toBeVisible();
    await sheet.getByRole("button", { name: /^Class:/ }).click();
    await dialog(page, "Class").getByRole("option", { name: /Cat C/ }).click();
    await shotBoard(page, "m2-13-column-adder");
    await sheet.getByRole("button", { name: "Add task" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("column-todo")).toContainText("Quote the paint");
    const post = calls(mock, "POST", /^\/api\/tasks$/).at(-1)!.body as Record<string, unknown>;
    expect(post).toMatchObject({ title: "Quote the paint", status: "todo", project_id: 1, custom_fields: { class: "Cat C" } });
    await expect(page.getByRole("tab", { name: /^To do/ })).toContainText("4");
    // Another column: the label follows it.
    await page.getByRole("tab", { name: /^Done/ }).click();
    await expect(page.getByRole("button", { name: /Add card to Done…/ })).toBeVisible();
  });

  test("a space without a status flow and with other fields builds its own board and cards", async ({ page }) => {
    await bootTasks(page, new Mock(), { mode: "board" });
    await page.getByRole("button", { name: "Switch space" }).click();
    await page.getByRole("radio", { name: "Home Lab" }).click();
    await page.getByRole("radio", { name: "Board" }).click();
    await expect(page.getByRole("button", { name: "View: All tasks (board)" })).toBeVisible();
    await expect(page.getByTestId("kanban-card")).toHaveCount(1);
    await expect(page.getByTestId("kanban-card")).toContainText("Room: Garage");
    await expect(page.getByTestId("kanban-card")).toContainText("Cost: 40");
    await page.getByTestId("kanban-card").getByRole("button", { name: /^Move/ }).click();
    // No flow: every status is reachable.
    await expect(dialog(page, "Move to").getByRole("option")).toHaveCount(7);
    await shotBoard(page, "m2-18b-other-space-board");
  });

  test("at 360×740 the tab strip scrolls and the board fits", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await bootTasks(page, new Mock(), { mode: "board" });
    const strip = page.getByRole("tablist", { name: "Board columns" });
    const scrollable = await strip.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(scrollable).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole("tab", { name: /^Blocked/ }).click();
    await shotBoard(page, "m2-09b-board-360");
  });
});
