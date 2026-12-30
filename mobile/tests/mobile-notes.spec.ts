import { expect, test, type Page } from "@playwright/test";

import { cardNotes, ILLUSTRATION, LISTEN, localFileCalls, mockApi, Mock, PDF, RUDDER, SPREADSHEET, WHITEBOARD } from "./fixtures";

const RUDDER_PATH = "C7801/Design/Rudder stock scantlings.md";
// Sheets and popovers slide in over ~180ms: shoot them at rest.
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(320);
  await page.screenshot({ path: `screenshots/${name}.png` });
};

async function boot(page: Page, mock = new Mock()) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mockApi(page, mock);
  await page.goto("/m/");
  await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
  await expect(page.getByText("C7801", { exact: true }).first()).toBeVisible();
  return { mock, errors };
}

const row = (page: Page, name: string) => page.getByRole("treeitem").filter({ hasText: name }).first();

async function openRudder(page: Page) {
  await row(page, "C7801").getByRole("button").first().click();
  await row(page, "Design").getByRole("button").first().click();
  await row(page, "Rudder stock scantlings").getByRole("button").first().click();
  await expect(page.getByTestId("viewer-title")).toHaveText("Rudder stock scantlings");
}

// ---- 1. Tree ----------------------------------------------------------------------------------------------------------

test.describe("notes tree", () => {
  test("drill-down: folders open in place, breadcrumbs jump back, the folder persists, rows are flat", async ({ page }) => {
    const { errors } = await boot(page);
    await shot(page, "r6-02-notes-root");
    // Root: flat folder rows, nothing nested yet, no breadcrumb bar.
    await expect(page.getByTestId("folder-breadcrumbs")).toHaveCount(0);
    await expect(page.getByText("Stability booklet — freeboard check")).toHaveCount(0);
    await row(page, "C7801").getByRole("button").first().click();
    const crumbs = page.getByTestId("folder-breadcrumbs");
    await expect(crumbs).toBeVisible();
    await expect(crumbs.locator('[aria-current="location"]')).toHaveText("C7801");
    await row(page, "Design").getByRole("button").first().click();
    await expect(crumbs.locator('[aria-current="location"]')).toHaveText("Design");
    await expect(page.getByText("Stability booklet — freeboard check")).toBeVisible();
    await expect(page.getByText("draft", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("published", { exact: true }).first()).toBeVisible();
    await shot(page, "01b-tree-expanded");
    await shot(page, "r5-02-notes-compact");
    await shot(page, "r6-03-notes-drilldown-breadcrumbs");
    // Flat: note rows sit flush left with no divider line.
    const noteRow = row(page, "Stability booklet");
    expect(await noteRow.evaluate((el) => getComputedStyle(el).borderBottomWidth)).toBe("0px");
    const treeBox = (await page.getByRole("tree").boundingBox())!;
    expect((await noteRow.boundingBox())!.x - treeBox.x).toBeLessThanOrEqual(1);
    // Persisted per space.
    await page.reload();
    await expect(page.getByTestId("folder-breadcrumbs").locator('[aria-current="location"]')).toHaveText("Design");
    await expect(page.getByText("Stability booklet — freeboard check")).toBeVisible();
    // Breadcrumb back to C7801, then Up one folder / All.
    await page.getByTestId("folder-breadcrumbs").getByRole("button", { name: "C7801" }).click();
    await expect(page.getByTestId("folder-breadcrumbs").locator('[aria-current="location"]')).toHaveText("C7801");
    const box = await row(page, "Design").getByRole("button").first().boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(35.5);
    expect(box!.height).toBeLessThanOrEqual(37);
    await row(page, "Design").getByRole("button").first().click();
    await page.getByRole("button", { name: "Up one folder" }).click();
    await expect(page.getByTestId("folder-breadcrumbs").locator('[aria-current="location"]')).toHaveText("C7801");
    await page.getByRole("button", { name: "All folders" }).click();
    await expect(page.getByTestId("folder-breadcrumbs")).toHaveCount(0);
    await expect(row(page, "R5301")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("search by text and #tag, with a tag chip, results and an empty state", async ({ page }) => {
    await boot(page);
    const search = page.getByRole("searchbox", { name: "Search notes or tags" });
    await search.fill("rudder");
    await expect(page.getByText("1 result")).toBeVisible();
    await expect(page.locator("mark")).toHaveText("Rudder");
    await expect(page.getByRole("tab", { name: "Tree" })).toHaveCount(0);
    await search.fill("#");
    await expect(page.getByRole("listbox", { name: "Tags" })).toBeVisible();
    await page.getByRole("option", { name: "#c7801" }).click();
    await expect(page.getByRole("button", { name: "Remove tag c7801" })).toBeVisible();
    await expect(page.getByText("3 results")).toBeVisible();
    await shot(page, "02-search-tag-chip");
    await search.fill("zzzz");
    await expect(page.getByTestId("search-empty")).toContainText("No notes match");
    await shot(page, "03-search-empty");
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(page.getByRole("tab", { name: "Tree" })).toBeVisible();
  });

  test("compact Tree/Cards/Recent toggle sits in the header, right of the title, above search", async ({ page }) => {
    await boot(page);
    const tabs = page.getByRole("tablist", { name: "Notes view" });
    const tb = (await tabs.boundingBox())!;
    const h1 = (await page.getByRole("heading", { name: "Notes", level: 1 }).boundingBox())!;
    const search = (await page.getByRole("searchbox", { name: "Search notes or tags" }).boundingBox())!;
    expect(tb.width).toBeLessThanOrEqual(116);
    expect(tb.height).toBeLessThanOrEqual(40);
    expect(tb.x).toBeGreaterThan(h1.x + h1.width);
    expect(tb.y + tb.height).toBeLessThanOrEqual(search.y);
    expect(tb.x + tb.width).toBeGreaterThan(page.viewportSize()!.width - 24);
    await expect(page.getByRole("tab", { name: "Tree" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Recent" }).click();
    await expect(page.getByRole("tab", { name: "Recent" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Tree" }).click();
    await expect(page.getByRole("tab", { name: "Tree" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("searchbox", { name: "Search notes or tags" }).fill("rudder");
    await expect(tabs).toHaveCount(0);
  });

  test("recent view groups by day and shows a skeleton while loading", async ({ page }) => {
    const mock = new Mock();
    mock.recentDelay = 1500;
    await mockApi(page, mock);
    await page.goto("/m/");
    await page.getByRole("tab", { name: "Recent" }).click();
    await expect(page.getByTestId("skeleton")).toBeVisible();
    await shot(page, "04a-recent-skeleton");
    await expect(page.getByRole("region", { name: "TODAY" })).toBeVisible({ timeout: 8000 });
    await expect(page.getByRole("region", { name: "EARLIER" })).toBeVisible();
    await expect(page.getByText("#stability")).toBeVisible();
    await shot(page, "04b-recent");
  });
});

// ---- 2. Action sheets ------------------------------------------------------------------------------------------------------

test.describe("action sheets", () => {
  test("folder sheet, project-root guard, note sheet, rename and delete", async ({ page }) => {
    const { mock } = await boot(page);

    // A project root can't be renamed, moved or deleted from here.
    await page.getByRole("button", { name: "Actions for C7801" }).click();
    const sheet = page.getByRole("dialog", { name: "Folder actions" });
    await expect(sheet.getByRole("button", { name: "New note here" })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "New subfolder" })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Rename" })).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Move…" })).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await shot(page, "05a-folder-sheet-project");
    await page.goBack();
    await expect(sheet).toHaveCount(0);

    // An ordinary folder has all of them.
    await row(page, "C7801").getByRole("button").first().click();
    await page.getByRole("button", { name: "Actions for Meetings" }).click();
    await expect(page.getByRole("button", { name: "Rename" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete" })).toBeVisible();
    await shot(page, "05b-folder-sheet");
    await page.goBack();

    // Note sheet.
        await row(page, "Design").getByRole("button").first().click();
    await page.getByRole("button", { name: "Actions for Rudder stock scantlings" }).click();
    const noteSheet = page.getByRole("dialog", { name: "Note actions" });
    await expect(noteSheet.getByRole("button", { name: "Duplicate" })).toBeVisible();
    await shot(page, "05c-note-sheet");

    // Rename, with the keyboard up (a short viewport), name selected without .md.
    await noteSheet.getByRole("button", { name: "Rename" }).click();
    await page.setViewportSize({ width: 390, height: 520 });
    const input = page.getByRole("textbox", { name: "Name" });
    await expect(input).toBeFocused();
    expect(await input.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!))).toBe("Rudder stock scantlings");
    await input.fill("Rudder stock sizing");
    await expect(page.getByRole("button", { name: "Rename", exact: true }).last()).toBeInViewport();
    await shot(page, "06-rename-keyboard");
    await page.getByRole("button", { name: "Rename", exact: true }).last().click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByText("Rudder stock sizing")).toBeVisible();
    expect(mock.requests.some((r) => r.url === "/api/content/rename")).toBe(true);

    // Duplicate.
    await page.getByRole("button", { name: "Actions for Rudder stock sizing" }).click();
    await page.getByRole("button", { name: "Duplicate" }).click();
    await expect(page.getByText("Rudder stock sizing (copy)")).toBeVisible();

    // Delete asks first, and says where it can be recovered.
    await page.getByRole("button", { name: "Actions for Rudder stock sizing (copy)" }).click();
    await page.getByRole("button", { name: "Delete" }).click();
    const confirm = page.getByRole("dialog", { name: "Delete" });
    await expect(confirm).toContainText("Recoverable from version history on desktop");
    await shot(page, "05d-delete-confirm");
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(page.getByText("Rudder stock sizing (copy)")).toHaveCount(0);
  });

  test("move picker disables the folder itself and what is inside it", async ({ page }) => {
    const { mock } = await boot(page);
    await row(page, "C7801").getByRole("button").first().click();
    await page.getByRole("button", { name: "Actions for Design" }).click();
    await page.getByRole("button", { name: "Move…" }).click();
    const sheet = page.getByRole("dialog", { name: "Move to folder" });
    await expect(sheet.getByRole("radio", { name: /Design/ })).toBeDisabled();
    await sheet.getByRole("radio", { name: /Meetings/ }).click();
    await sheet.getByRole("button", { name: /Move here/ }).click();
    await expect.poll(() => mock.requests.find((r) => r.url === "/api/content/move")?.body).toMatchObject({ path: "C7801/Design", destination: "C7801/Meetings" });
  });

  test("Back closes the sheet before it leaves the screen", async ({ page }) => {
    await boot(page);
    await row(page, "C7801").getByRole("button").first().click();
    await page.getByRole("button", { name: "Actions for Meetings" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
    // A scrim tap does the same.
    await page.getByRole("button", { name: "Actions for Meetings" }).click();
    await page.getByTestId("scrim").click({ position: { x: 20, y: 20 } });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // And so does a long-press open the same sheet.
    const target = row(page, "Meetings").getByRole("button").first();
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 20);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
    await expect(page.getByRole("dialog", { name: "Folder actions" })).toBeVisible();
  });
});

// ---- 3. New note ----------------------------------------------------------------------------------------------------------

test.describe("new note", () => {
  test("sheet, folder picker, template list, sticky CTA with the keyboard up, create", async ({ page }) => {
    const { mock } = await boot(page);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByRole("menuitem", { name: "New note" }).click();
    const sheet = page.getByRole("dialog", { name: "New note" });
    const title = sheet.getByLabel("Title");
    await expect(title).toBeFocused();
    const cta = sheet.getByRole("button", { name: "Create Draft Note" });
    await expect(cta).toBeDisabled();
    await expect(sheet).toContainText("C7801/Notes-in");
    await shot(page, "07a-new-note-default");

    await sheet.getByRole("button", { name: /Destination folder|C7801\/Notes-in/ }).first().click();
    await expect(page.getByRole("dialog", { name: "Choose folder" })).toBeVisible();
    await shot(page, "07b-folder-picker");
    await page.getByRole("radio", { name: /Meetings/ }).click();
    await page.getByRole("button", { name: /^Use Meetings/ }).click();
    await expect(sheet.getByText("C7801/Meetings")).toBeVisible();

    await sheet.getByRole("button", { name: /Blank Note/ }).click();
    await expect(page.getByRole("radio", { name: /Design review/ })).toBeVisible();
    await shot(page, "07c-template-list");
    await page.getByRole("radio", { name: /Design review/ }).click();
    await expect(sheet.getByText("Design review")).toBeVisible();

    // Keyboard up: the CTA is still on screen.
    await page.setViewportSize({ width: 390, height: 520 });
    await title.fill("Hull girder check");
    await expect(cta).toBeEnabled();
    await expect(cta).toBeInViewport();
    await shot(page, "07d-new-note-keyboard");
    await cta.click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("note-editor")).toBeVisible();
    await expect(page.getByLabel("Title")).toHaveValue("Hull girder check");
    const post = mock.requests.find((r) => r.method === "POST" && r.url === "/api/notes");
    expect(post?.body).toMatchObject({ space_id: 1, path: "C7801/Meetings/Hull girder check", template: "Design review.md", title: "Hull girder check" });
    // The bottom navigation is gone in the editor.
    await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
  });

  test("a title already in use is reported without losing the sheet", async ({ page }) => {
    await boot(page);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByRole("menuitem", { name: "New note" }).click();
    await page.getByLabel("Title").fill("Weekly sync");
    // Pick the Meetings folder where "Weekly sync" exists.
    await page.getByRole("button", { name: /C7801\/Notes-in/ }).click();
    await page.getByRole("radio", { name: /Meetings/ }).click();
    await page.getByRole("button", { name: /^Use Meetings/ }).click();
    await page.getByRole("button", { name: "Create Draft Note" }).click();
    await expect(page.getByRole("alert")).toContainText("already exists");
    await expect(page.getByLabel("Title")).toHaveValue("Weekly sync");
  });
});

// ---- 4. Viewer ----------------------------------------------------------------------------------------------------------

test.describe("viewer", () => {
  test("published note: linked tasks, math, table, image, inert paths, desktop cards", async ({ page }) => {
    const { mock, errors } = await boot(page);
    await openRudder(page);
    await shot(page, "08a-viewer-top");

    // Linked tasks: the same single-line pill a note shows (status + title, no due date), inside the collapsed-by-default References.
    await page.getByTestId("references-toggle").click();
    const tasks = page.getByRole("region", { name: "References" });
    await expect(tasks).toContainText("Order the steel");
    await expect(tasks.locator(".reference-pill.task", { hasText: "Order the steel" })).toContainText("IN PROGRESS");
    await expect(tasks).not.toContainText(/overdue/i);
    const taskRow = tasks.getByRole("button", { name: /Order the steel/ });
    expect((await taskRow.boundingBox())!.height).toBeLessThanOrEqual(34);
    await expect(page.getByRole("button", { name: /Edit/ })).toBeVisible();
    expect((await page.getByRole("button", { name: "Edit", exact: true }).boundingBox())!.height).toBeCloseTo(32, 0);

    // Math, rendered (KaTeX), the display kind scrolls rather than wraps.
    await expect(page.locator(".katex").first()).toBeVisible();
    await expect(page.locator(".katex-display")).toHaveCount(1);

    // Checklist: inert but not disabled-looking.
    const boxes = page.getByRole("checkbox", { name: "Checklist item" });
    await expect(boxes).toHaveCount(2);
    await expect(boxes.first()).toBeChecked();
    await boxes.nth(1).click({ force: true });
    await expect(boxes.nth(1)).not.toBeChecked();

    // The table overflows: scrolls inside its wrapper with a fade and hint, which go away at the end.
    const wrap = page.getByTestId("table-wrap");
    await wrap.scrollIntoViewIfNeeded();
    await expect(wrap).toHaveAttribute("data-overflowing", "true");
    await expect(page.getByTestId("table-fade")).toBeVisible();
    await shot(page, "08b-viewer-table");
    await wrap.getByRole("region").evaluate((el) => (el.scrollLeft = el.scrollWidth));
    await expect(wrap).toHaveAttribute("data-overflowing", "false");
    await expect(page.getByTestId("table-fade")).toHaveCount(0);
    await shot(page, "08c-viewer-table-scrolled");
    // The page itself never scrolls sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Server paths: text only. No link, no request.
    await page.locator(".inert-path").first().scrollIntoViewIfNeeded();
    const inert = page.locator(".inert-path");
    await expect(inert).toHaveCount(4);
    const kinds = await inert.evaluateAll((els) => els.map((e) => ({ tag: e.tagName, role: e.getAttribute("role"), tabindex: e.getAttribute("tabindex"), href: e.getAttribute("href") })));
    for (const k of kinds) expect(k).toEqual({ tag: "SPAN", role: null, tabindex: null, href: null });
    await expect(page.locator('a[href^="Y:"], a[href^="\\\\"], a[href^="file:"]')).toHaveCount(0);
    await shot(page, "08d-viewer-paths");
    const before = mock.requests.length;
    for (let i = 0; i < 4; i++) await inert.nth(i).click();
    await page.waitForTimeout(300);
    expect(mock.requests.length).toBe(before);
    expect(localFileCalls(mock)).toEqual([]);
    expect(page.url()).toContain("/m/");

    // Desktop widgets: four neutral cards with a lock and the same caption; the listen block is interactive now.
    const cards = page.locator(".desktop-card");
    await expect(cards).toHaveCount(4);
    await expect(page.getByTestId("listen-widget")).toBeVisible();
    await expect(page.locator('.desktop-card[data-desktop-block="listen"]')).toHaveCount(0);
    for (const kind of ["whiteboard", "spreadsheet", "pdf", "illustration"]) {
      const card = page.locator(`.desktop-card[data-desktop-block="${kind}"]`);
      await expect(card).toContainText(kind.toUpperCase());
      await expect(card).toContainText("Edit on desktop");
      const h = (await card.boundingBox())!.height;
      expect(h).toBeGreaterThanOrEqual(60);
      expect(h).toBeLessThanOrEqual(84);
    }
    await expect(page.locator('.desktop-card[data-desktop-block="spreadsheet"]')).toContainText("Budget.xlsx");
    await expect(page.locator('.desktop-card[data-desktop-block="pdf"]')).toContainText("Class rules extract.pdf");
    await page.locator(".desktop-card").first().scrollIntoViewIfNeeded();
    await shot(page, "08e-viewer-desktop-cards");
    expect(errors).toEqual([]);
  });

  test("a linked task opens the task sheet; a failed load can be retried", async ({ page }) => {
    const mock = new Mock();
    mock.failTasks = true;
    await boot(page, mock);
    await openRudder(page);
    await page.getByTestId("references-toggle").click();
    await expect(page.getByRole("alert").filter({ hasText: "Couldn't load linked tasks" })).toBeVisible();
    await shot(page, "09a-linked-tasks-error");
    // The note is still readable.
    await expect(page.getByTestId("note-body")).toContainText("Rudder stock scantlings follow");
    mock.failTasks = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await page.getByRole("region", { name: "References" }).getByRole("button", { name: /Order the steel/ }).click();
    const sheet = page.getByRole("dialog", { name: "Task 12" });
    await expect(sheet).toContainText("TASK #12");
    await expect(sheet.getByLabel("Title")).toHaveValue("Order the steel");
    await expect(sheet.getByLabel("Priority")).toHaveValue("high");
    await expect(sheet).toContainText("AM");
    await expect(sheet.getByLabel("Due date")).toHaveValue("2026-12-01");
    // The description's server path is inert too.
    await expect(sheet.locator(".inert-path")).toHaveText("Y:\\Specs\\steel.pdf");
    await shot(page, "09b-task-sheet-from-note");
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("viewer-title")).toBeVisible();
  });

  test("inline pills open the task sheet and push the note viewer; Back pops", async ({ page }) => {
    await boot(page);
    await openRudder(page);
    await page.getByTestId("note-body").getByRole("button", { name: "Order the steel" }).click();
    await expect(page.getByRole("dialog", { name: "Task 12" })).toBeVisible();
    await page.goBack();
    await page.getByTestId("note-body").getByRole("button", { name: "Stability booklet" }).click();
    // The referenced note is a draft: it opens on top of this one, straight in the editor.
    await expect(page.locator("[data-testid=note-editor]:visible").getByLabel("Title")).toHaveValue("Stability booklet — freeboard check");
    await page.goBack();
    await expect(page.locator("[data-testid=viewer-title]:visible")).toHaveText("Rudder stock scantlings");
    const link = page.getByRole("link", { name: "Supplier" });
    await expect(link).toHaveAttribute("rel", /noopener/);
    await expect(link).toHaveAttribute("href", "https://example.com/steel");
  });

  test("an image opens a lightbox: close button and Back close it; zoom works", async ({ page }) => {
    await boot(page);
    await openRudder(page);
    const img = page.getByRole("button", { name: "Open image: Rudder section" });
    await img.scrollIntoViewIfNeeded();
    await expect(img.locator("img")).toBeVisible();
    await img.click();
    const box = page.getByRole("dialog", { name: /Image/ });
    await expect(box).toBeVisible();
    await expect(page.getByRole("button", { name: "Close image" })).toBeVisible();
    expect((await page.getByRole("button", { name: "Close image" }).boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await shot(page, "10a-lightbox");
    // Double-tap zooms to 2x, and again returns.
    const surface = page.getByTestId("lightbox-surface");
    const s = (await surface.boundingBox())!;
    await page.mouse.dblclick(s.x + s.width / 2, s.y + s.height / 2);
    await expect(page.getByTestId("lightbox-image")).toHaveAttribute("data-scale", "2");
    await shot(page, "10b-lightbox-zoomed");
    await page.mouse.dblclick(s.x + s.width / 2, s.y + s.height / 2);
    await expect(page.getByTestId("lightbox-image")).toHaveAttribute("data-scale", "1");
    await page.goBack();
    await expect(box).toHaveCount(0);
    await expect(page.getByTestId("viewer-title")).toBeVisible();
    await img.click();
    await page.getByRole("button", { name: "Close image" }).click();
    await expect(box).toHaveCount(0);
    await expect(page.getByTestId("viewer-title")).toBeVisible();
  });
});

// ---- 5. Editor ----------------------------------------------------------------------------------------------------------

const FENCES: [string, string][] = [
  ["whiteboard", WHITEBOARD],
  ["spreadsheet", SPREADSHEET],
  ["pdf", PDF],
  ["listen", LISTEN],
  ["illustration", ILLUSTRATION],
];

async function editRudder(page: Page) {
  await openRudder(page);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByTestId("note-editor")).toBeVisible();
  await expect(page.locator(".ProseMirror")).toBeVisible();
}

test.describe("editor", () => {
  test("Edit flips the note to draft; nothing is saved until the document really changes", async ({ page }) => {
    const { mock } = await boot(page);
    await editRudder(page);
    expect(mock.puts).toEqual([{ space_id: 1, path: RUDDER_PATH, state: "draft" }]);
    // Focus, blur, selection and a wait: no body save.
    await page.locator(".ProseMirror p").first().click();
    await page.keyboard.press("End");
    await page.waitForTimeout(2600);
    await page.getByLabel("Title").click();
    await page.waitForTimeout(600);
    expect(mock.puts.filter((p) => "content" in p)).toEqual([]);
    await expect(page.getByTestId("save-state")).toHaveAttribute("data-state", "saved");
  });

  test("editing one paragraph keeps every desktop widget byte for byte, and Backspace beside one removes nothing", async ({ page }) => {
    const { mock, errors } = await boot(page);
    await editRudder(page);
    await expect(page.locator(".desktop-card")).toHaveCount(4);
    await page.locator(".desktop-card").first().scrollIntoViewIfNeeded();
    await shot(page, "11a-editor-desktop-cards");

    // Backspace at the start of the paragraph after the last widget, and Delete at the end of the one before.
    const last = page.locator(".ProseMirror > p", { hasText: "Closing paragraph" });
    await last.click();
    await page.keyboard.press("Home");
    for (let i = 0; i < 3; i++) await page.keyboard.press("Backspace");
    await expect(page.locator(".desktop-card")).toHaveCount(4);
    // Select a card and try to delete it.
    await page.locator('.desktop-card[data-desktop-block="pdf"]').click();
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Delete");
    await expect(page.locator(".desktop-card")).toHaveCount(4);
    await expect(page.getByTestId("listen-widget")).toHaveCount(1);

    // Edit one paragraph.
    const first = page.locator(".ProseMirror > p").first();
    await first.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" EDITED-HERE");
    await expect.poll(() => mock.puts.find((p) => typeof p.content === "string"), { timeout: 6000 }).toBeTruthy();
    const saved = String(mock.puts.find((p) => typeof p.content === "string")!.content);
    expect(saved).toContain("EDITED-HERE");
    for (const [kind, data] of FENCES) expect(saved, kind).toContain("```" + kind + "\n" + data + "\n```");
    // Everything else reads as it did: only the edited paragraph differs, apart from what the markdown serializer
    // always normalises (the desktop editor does the same): a table's column padding, and the path paragraph's link title.
    const squash = (l: string) => l.replace(/-{3,}/g, "---").replace(/\s+/g, " ").replace(/ \| /g, "|");
    const before = RUDDER.trim().split(/\r?\n/).map(squash);
    const after = saved.trim().split(/\r?\n/);
    const changed = after.filter((l) => !before.includes(squash(l)));
    console.log("round-trip changed lines:", JSON.stringify(changed));
    expect(changed.filter((l) => !l.includes("EDITED-HERE") && !l.startsWith("Drawings live on"))).toEqual([]);
    const paths = after.find((l) => l.startsWith("Drawings live on"))!;
    expect(paths).toContain("Y:\\Projects\\C7801\\Drawings");
    expect(paths).toContain("fileserver");
    expect(paths).toContain("file:///Y:/Projects/C7801/spec.pdf");
    await expect(page.getByTestId("save-state")).toHaveAttribute("data-state", "saved");
    expect(errors).toEqual([]);
  });

  test("toolbar sits above the keyboard (390×544): caret visible, save pill, popovers, undo/redo", async ({ page }) => {
    await boot(page);
    await editRudder(page);
    await page.locator(".ProseMirror > p").first().click();
    await page.setViewportSize({ width: 390, height: 544 });
    const toolbar = page.getByTestId("editor-toolbar");
    await expect(toolbar).toBeInViewport();
    const tb = (await toolbar.boundingBox())!;
    expect(tb.y + tb.height).toBeLessThanOrEqual(544 + 1);
    await page.keyboard.press("End");
    await page.keyboard.type(" more");
    await shot(page, "12a-editor-keyboard");
    await expect(page.getByTestId("save-state")).toContainText("draft");

    // Every toolbar target is 44px.
    for (const name of ["Undo", "Redo", "Text style", "Bold", "Italic", "Strikethrough", "Checklist", "Text colour", "Attach"]) {
      const b = (await page.getByRole("button", { name, exact: true }).boundingBox())!;
      expect(b.height, name).toBeGreaterThanOrEqual(44);
      expect(b.width, name).toBeGreaterThanOrEqual(44);
    }

    // Bold toggles with an active state; the keyboard (focus) stays in the editor.
    await page.getByRole("button", { name: "Bold" }).click();
    await expect(page.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".ProseMirror")).toBeFocused();
    await page.getByRole("button", { name: "Bold" }).click();

    // Undo and redo.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator(".ProseMirror > p").first()).not.toContainText("more");
    await page.getByRole("button", { name: "Redo" }).click();
    await expect(page.locator(".ProseMirror > p").first()).toContainText("more");

    // Heading popover.
    await page.getByRole("button", { name: "Text style" }).click();
    await expect(page.getByRole("menuitemradio")).toHaveCount(4);
    await shot(page, "12b-heading-popover");
    await page.getByRole("menuitemradio", { name: "Heading 2" }).click();
    await expect(page.locator(".ProseMirror h2")).toHaveCount(2);
    await page.getByRole("button", { name: "Undo" }).click();

    // Colour popover: 8 swatches at 44px, Reset, active underline.
    await page.getByRole("button", { name: "Text colour" }).click();
    const colour = page.getByRole("dialog", { name: "Text colour" });
    await expect(colour.getByRole("button", { name: /^(Red|Orange|Yellow|Green|Blue|Purple|Pink|Grey)$/ })).toHaveCount(8);
    for (const sw of await colour.getByRole("button", { name: /^(Red|Orange|Yellow|Green|Blue|Purple|Pink|Grey)$/ }).all()) {
      expect((await sw.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect((await colour.getByRole("button", { name: "Reset colour" }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await shot(page, "13a-colour-popover");
    // Tap outside dismisses.
    await page.getByTestId("editor-scroll").click({ position: { x: 20, y: 20 } });
    await expect(colour).toHaveCount(0);

    // Attach popover.
    await page.locator(".ProseMirror > p").first().click();
    await page.getByRole("button", { name: "Attach" }).click();
    const attach = page.getByRole("dialog", { name: "Attach" });
    for (const label of ["Take photo", "Choose from gallery", "Web link", "Reference note"]) await expect(attach.getByRole("menuitem", { name: label })).toBeVisible();
    await shot(page, "13b-attach-popover");
  });

  test("colour is saved as the desktop saves it, and a photo uploads with a placeholder", async ({ page }) => {
    const { mock } = await boot(page);
    await editRudder(page);
    await page.locator(".ProseMirror > p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" tinted");
    await page.keyboard.down("Shift");
    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowLeft");
    await page.keyboard.up("Shift");
    await page.getByRole("button", { name: "Text colour" }).click();
    await page.getByRole("button", { name: "Blue" }).click();
    await expect.poll(() => mock.puts.some((p) => typeof p.content === "string" && String(p.content).includes('<span style="color: #6cb6ea">tinted</span>'))).toBe(true);

    // A photo: a placeholder with progress shows, then the image replaces it.
    await page.getByRole("button", { name: "Attach" }).click();
    await page.getByTestId("gallery-input").setInputFiles({ name: "hull.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") });
    await expect.poll(() => mock.requests.some((r) => r.url === "/api/notes/image")).toBe(true);
    await expect(page.locator(".ProseMirror img[src*='uploaded.svg']")).toBeVisible({ timeout: 6000 });
    await expect(page.getByTestId("upload-chip")).toHaveCount(0);
    await expect.poll(() => mock.puts.some((p) => typeof p.content === "string" && String(p.content).includes("uploaded.svg"))).toBe(true);
  });

  test("a web link becomes a pill with the page's title; a note reference too", async ({ page }) => {
    const { mock } = await boot(page);
    await editRudder(page);
    await page.locator(".ProseMirror > p").first().click();
    await page.keyboard.press("End");
    await page.getByRole("button", { name: "Attach" }).click();
    await page.getByRole("menuitem", { name: "Web link" }).click();
    await page.getByRole("textbox", { name: "Web link" }).fill("https://example.com/plates");
    await page.getByRole("button", { name: "Insert link" }).click();
    await expect(page.locator(".ProseMirror .reference-pill.url", { hasText: "Steel supplier" })).toBeVisible();
    await page.getByRole("button", { name: "Attach" }).click();
    await page.getByRole("menuitem", { name: "Reference note" }).click();
    await page.getByRole("button", { name: /Weekly sync/ }).click();
    await expect(page.locator(".ProseMirror .reference-pill.note", { hasText: "Weekly sync" })).toBeVisible();
    await expect.poll(() => mock.puts.some((p) => typeof p.content === "string" && String(p.content).includes('"ref:note"') && String(p.content).includes('"ref:url"'))).toBe(true);
  });

  test("toolbar fits a 360×740 phone: it scrolls sideways with a fade and Attach stays pinned", async ({ page }) => {
    await boot(page);
    await page.setViewportSize({ width: 360, height: 740 });
    await editRudder(page);
    await page.locator(".ProseMirror > p").first().click();
    const attach = page.getByRole("button", { name: "Attach" });
    const a = (await attach.boundingBox())!;
    expect(a.x + a.width).toBeLessThanOrEqual(360);
    await expect(page.getByTestId("toolbar-fade")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(page, "14a-editor-360");
    // The colour button is reachable by scrolling the strip.
    await page.getByRole("button", { name: "Text colour" }).scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "Text colour" }).click();
    const pop = (await page.getByRole("dialog", { name: "Text colour" }).boundingBox())!;
    expect(pop.x).toBeGreaterThanOrEqual(0);
    expect(pop.x + pop.width).toBeLessThanOrEqual(360);
    await shot(page, "14b-colour-360");
  });

  test("a title that another note already has: inline banner, edits kept, no data lost", async ({ page }) => {
    const { mock } = await boot(page);
    await row(page, "C7801").getByRole("button").first().click();
    await row(page, "Design").getByRole("button").first().click();
    await page.getByRole("button", { name: /Stability booklet — freeboard check/ }).first().click();
    await expect(page.getByTestId("note-editor")).toBeVisible();
    await page.locator(".ProseMirror").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Body edit survives.");
    await page.getByLabel("Title").fill("Rudder stock scantlings");
    await expect(page.getByTestId("title-conflict")).toBeVisible({ timeout: 7000 });
    await shot(page, "15-title-conflict");
    await expect(page.getByTestId("title-conflict")).toContainText("Another note in this folder is already called");
    // The body was still saved, and the title is still what was typed.
    expect(mock.puts.some((p) => typeof p.content === "string" && String(p.content).includes("Body edit survives."))).toBe(true);
    await expect(page.getByLabel("Title")).toHaveValue("Rudder stock scantlings");
    await expect(page.locator(".ProseMirror")).toContainText("Body edit survives.");
    // A different title clears the banner and renames the note.
    await page.getByLabel("Title").fill("Stability booklet v2");
    await expect(page.getByTestId("title-conflict")).toHaveCount(0);
    await expect.poll(() => Object.keys(mock.notes).some((k) => k.endsWith("Stability booklet v2.md")), { timeout: 6000 }).toBe(true);
  });

  test("tags: add with autocomplete (lowercased, # stripped), remove with a 44px target; publish returns to the viewer", async ({ page }) => {
    const { mock } = await boot(page);
    await editRudder(page);
    await page.getByRole("button", { name: "+ Add tag" }).click();
    await page.getByLabel("New tag").fill("#Urgent");
    await page.getByLabel("New tag").press("Enter");
    await expect(page.getByRole("group", { name: "Tags" })).toContainText("#urgent");
    const x = (await page.getByRole("button", { name: "Remove tag c7801" }).boundingBox())!;
    expect(x.height).toBeGreaterThanOrEqual(44);
    await page.getByRole("button", { name: "Remove tag structure" }).click();
    await expect.poll(() => mock.puts.find((p) => Array.isArray(p.tags))?.tags, { timeout: 6000 }).toEqual(["c7801", "urgent"]);
    await page.getByRole("button", { name: "+ Add tag" }).click();
    await page.getByLabel("New tag").fill("str");
    await expect(page.getByRole("option", { name: "#structure" })).toBeVisible();
    await shot(page, "16-tag-autocomplete");
    await page.getByLabel("New tag").press("Escape");

    await page.getByTestId("note-editor").getByRole("button", { name: "Publish" }).click();
    await expect(page.getByTestId("note-viewer")).toBeVisible();
    expect(mock.puts.at(-1)).toMatchObject({ state: "published" });
    expect(mock.notes[RUDDER_PATH].frontmatter.state).toBe("published");
    await expect(page.getByTestId("viewer-scroll")).toContainText("#urgent");
  });

  test("Back leaves the editor for the viewer, then the viewer for the list", async ({ page }) => {
    await boot(page);
    await editRudder(page);
    await page.goBack();
    await expect(page.getByTestId("note-viewer")).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
    await expect(page.getByTestId("note-viewer")).toHaveCount(0);
  });

  test("edits are saved when the page is hidden, and held (not lost) while offline", async ({ page }) => {
    const { mock } = await boot(page);
    await editRudder(page);
    await page.locator(".ProseMirror > p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" hidden-save");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => mock.puts.some((p) => String(p.content ?? "").includes("hidden-save")), { timeout: 1500 }).toBe(true);

    mock.healthy = false;
    await page.keyboard.type(" offline-edit");
    await expect(page.getByTestId("save-state")).toHaveAttribute("data-state", "offline", { timeout: 8000 });
    await expect(page.getByTestId("save-state")).toContainText("Offline · not saved");
    await shot(page, "17-editor-offline");
    mock.healthy = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => mock.puts.some((p) => String(p.content ?? "").includes("offline-edit")), { timeout: 8000 }).toBe(true);
  });
});

// ---- 6. Shell ----------------------------------------------------------------------------------------------------------

test.describe("shell", () => {
  test("space switcher lists spaces and reloads the tree", async ({ page }) => {
    await boot(page);
    await page.getByRole("button", { name: "Switch space" }).click();
    const sheet = page.getByRole("dialog", { name: "Switch space" });
    await expect(sheet.getByRole("radio", { name: "Naval Architecture" })).toBeChecked();
    await shot(page, "18a-space-switcher");
    await sheet.getByRole("radio", { name: "Home Lab" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Switch space" })).toContainText("Home Lab");
    expect(await page.evaluate(() => localStorage.getItem("copilot.mobile.space"))).toBe("2");
  });

  test("Tasks and Co-Pilot are real tabs; Back returns to Notes", async ({ page }) => {
    await boot(page);
    await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Tasks" }).click();
    await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Tasks" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("tasks-tab")).toBeVisible();
    await expect(page.getByText("Tasks aren't in the mobile app yet. Use the desktop for now.")).toHaveCount(0);
    await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Co-Pilot" }).click();
    await expect(page.getByTestId("copilot-tab")).toBeVisible();
    await expect(page.getByText("Co-Pilot chat isn't in the mobile app yet. Use the desktop for now.")).toHaveCount(0);
    await page.goBack();
    await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Notes" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
    // The nav labels are at least 12px and every tab is 44px+.
    const tab = (await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Tasks" }).boundingBox())!;
    expect(tab.height).toBeGreaterThanOrEqual(56);
  });

  test("connection states: tailnet, reconnecting…, offline banner; recovers", async ({ page }) => {
    const { mock } = await boot(page);
    const status = page.getByTestId("connection-status");
    await expect(status).toHaveAttribute("data-state", "connected");
    await expect(status).toContainText("tailnet");
    await expect(page.getByTestId("connection-banner")).toHaveCount(0);
    await shot(page, "20a-connected");

    mock.healthy = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(status).toHaveAttribute("data-state", "reconnecting", { timeout: 6000 });
    await expect(page.getByTestId("connection-banner")).toContainText("reconnecting…");
    await shot(page, "20b-reconnecting");

    await expect(status).toHaveAttribute("data-state", "offline", { timeout: 20000 });
    await expect(page.getByTestId("connection-banner")).toContainText("offline · edits not saved · showing last loaded");
    // The notes already on screen stay.
    await expect(page.getByText("C7801", { exact: true }).first()).toBeVisible();
    await shot(page, "20c-offline");

    mock.healthy = true;
    await expect(status).toHaveAttribute("data-state", "connected", { timeout: 10000 });
    await expect(page.getByTestId("connection-banner")).toHaveCount(0);
  });

  test("safe-area insets pad the bar and the navigation", async ({ page }) => {
    await boot(page);
    await page.addStyleTag({ content: ":root{--sat:28px;--sab:20px}" });
    const nav = (await page.getByRole("navigation", { name: "Primary" }).boundingBox())!;
    expect(nav.height).toBeGreaterThanOrEqual(56 + 20 - 1);
    await shot(page, "21-safe-area");
  });

  test("the app never reads a local file and never uses a Google font", async ({ page }) => {
    const external: string[] = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (!["127.0.0.1", "localhost"].includes(u.hostname) && !r.url().startsWith("data:")) external.push(r.url());
    });
    const { mock } = await boot(page);
    await openRudder(page);
    await page.waitForTimeout(500);
    expect(external).toEqual([]);
    expect(localFileCalls(mock)).toEqual([]);
  });
});

// ---- 7. Phone-testing feedback (a–f) -------------------------------------------------------------------------------------

test.describe("phone feedback", () => {
  test("(a) bullet and numbered lists sit beside the checklist", async ({ page }) => {
    const { mock } = await boot(page);
    await editRudder(page);
    const bullet = page.getByRole("button", { name: "Bullet list" });
    const numbered = page.getByRole("button", { name: "Numbered list" });
    await page.locator(".ProseMirror > p").first().click();
    for (const b of [bullet, numbered, page.getByRole("button", { name: "Checklist" })]) {
      const box = (await b.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    // A bulleted item on its own line at the very top.
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowUp");
    await bullet.click();
    await page.keyboard.type("first bullet");
    await expect(bullet).toHaveAttribute("aria-pressed", "true");
    // A numbered item in the closing paragraph.
    await page.locator(".ProseMirror > p").last().click();
    await page.keyboard.press("Enter");
    await numbered.click();
    await page.keyboard.type("first number");
    await expect(numbered).toHaveAttribute("aria-pressed", "true");
    await shot(page, "18a-list-buttons");
    await expect.poll(() => mock.puts.some((p) => /(^|\n)- [^\n]*first bullet/.test(String(p.content ?? "")) && /(^|\n)1\. [^\n]*first number/.test(String(p.content ?? ""))), { timeout: 6000 }).toBe(true);
  });
  test("(b) a draft opens straight in the editor (no save, no keyboard); published stays a viewer", async ({ page }) => {
    const { mock } = await boot(page);
    await row(page, "C7801").getByRole("button").first().click();
    await row(page, "Design").getByRole("button").first().click();
    await page.getByRole("button", { name: /Stability booklet — freeboard check/ }).first().click();
    await expect(page.getByTestId("note-editor")).toBeVisible();
    await expect(page.locator(".ProseMirror")).not.toBeFocused();
    await page.waitForTimeout(2600);
    expect(mock.puts).toEqual([]);
    await shot(page, "18b-draft-opens-in-editor");
    await page.goBack();
    await page.getByRole("tab", { name: "Recent" }).click();
    await page.getByRole("button", { name: /Loose thought/ }).first().click();
    await expect(page.getByTestId("note-editor")).toBeVisible();
    await page.goBack();
    await page.getByRole("tab", { name: "Tree" }).click();
    await page.getByRole("button", { name: /Rudder stock scantlings/ }).first().click();
    await expect(page.getByTestId("note-viewer")).toBeVisible();
    expect(mock.puts).toEqual([]);
  });

  test("(c) a pasted web address becomes a link pill that picks up the page title; server paths stay text", async ({ page }) => {
    const { mock } = await boot(page);
    await editRudder(page);
    await page.locator(".ProseMirror > p").first().click();
    await page.keyboard.press("End");
    const paste = (text: string) =>
      page.evaluate((t) => {
        const dt = new DataTransfer();
        dt.setData("text/plain", t);
        document.querySelector(".ProseMirror")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, text);
    await paste("https://example.com/plates");
    await expect(page.locator(".ProseMirror .reference-pill.url", { hasText: "Steel supplier — plates" })).toBeVisible();
    const pasted = page.locator(".ProseMirror .reference-pill.url", { hasText: "Steel supplier" });
    await expect(pasted).toHaveCount(1);
    const all = await page.locator(".ProseMirror .reference-pill.url").count();
    await paste("Y:\\Projects\\C7801\\plan.pdf");
    await expect(page.locator(".ProseMirror .reference-pill.url")).toHaveCount(all);
    await expect.poll(() => mock.puts.some((p) => String(p.content ?? "").includes('"ref:url"')), { timeout: 6000 }).toBe(true);
  });

  test("(d) Web link starts empty, takes a pasted URL without doubling, and a bare domain", async ({ page }) => {
    const { mock } = await boot(page);
    await editRudder(page);
    await page.locator(".ProseMirror > p").first().click();
    await page.keyboard.press("End");
    await page.getByRole("button", { name: "Attach" }).click();
    await page.getByRole("menuitem", { name: "Web link" }).click();
    const input = page.getByRole("textbox", { name: "Web link" });
    await expect(input).toHaveValue("");
    await expect(input).toHaveAttribute("placeholder", "Paste or type a web link");
    await expect(page.getByRole("button", { name: "Insert link" })).toBeDisabled();
    await shot(page, "18d-web-link-empty");
    await input.fill("https://https://example.com/a");
    await page.getByRole("button", { name: "Insert link" }).click();
    await expect(page.locator(".ProseMirror .reference-pill.url")).toHaveCount(1);
    await page.getByRole("button", { name: "Attach" }).click();
    await page.getByRole("menuitem", { name: "Web link" }).click();
    await page.getByRole("textbox", { name: "Web link" }).fill("example.com/page");
    await page.getByRole("button", { name: "Insert link" }).click();
    await expect(page.locator(".ProseMirror .reference-pill.url")).toHaveCount(2);
    await expect.poll(() => mock.puts.some((p) => String(p.content ?? "").includes("(https://example.com/a ") && String(p.content ?? "").includes("(https://example.com/page ")), { timeout: 6000 }).toBe(true);
    await page.getByRole("button", { name: "Attach" }).click();
    await page.getByRole("menuitem", { name: "Web link" }).click();
    await page.getByRole("textbox", { name: "Web link" }).fill("Y:\\Projects\\x");
    await expect(page.getByRole("button", { name: "Insert link" })).toBeDisabled();
  });

  test("(e) a long link title wraps inside a 12px-radius pill in the editor and truncates in the viewer", async ({ page }) => {
    const long = "Class society rules for the construction and classification of high speed craft, part B, chapter 4";
    const mock = new Mock();
    mock.notes["C7801/Design/Long pill.md"] = { frontmatter: { title: "Long pill", state: "published" }, content: `Read [${long}](https://example.com/rules "ref:url") now.\n`, modified: new Date().toISOString() };
    await boot(page, mock);
    await row(page, "C7801").getByRole("button").first().click();
    await row(page, "Design").getByRole("button").first().click();
    await page.getByRole("button", { name: /Long pill/ }).first().click();
    const vp = page.getByTestId("note-body").locator(".reference-pill.url");
    await expect(vp).toBeVisible();
    expect(await vp.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe("12px");
    expect(await vp.locator(".reference-pill-label").evaluate((el) => getComputedStyle(el).whiteSpace)).toBe("nowrap");
    await shot(page, "18e-pill-published");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const ep = page.locator(".ProseMirror .reference-pill.url");
    await expect(ep).toBeVisible();
    expect(await ep.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe("12px");
    const box = (await ep.boundingBox())!;
    expect(box.height).toBeGreaterThan(40);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(await ep.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await shot(page, "18e-pill-editor-wrapped");
  });

  test("(f) a wide first column wraps and scrolls with the table: the next columns stay reachable", async ({ page }) => {
    const first = "Items left onboard (protection 17.5 + tools and misc 10.0)";
    const mock = new Mock();
    mock.notes["C7801/Design/Wide table.md"] = {
      frontmatter: { title: "Wide table", state: "published" },
      content: `| ${first} | Mass kg | Lever m | Moment kNm | Notes | Reviewer |\n| --- | --- | --- | --- | --- | --- |\n| Fuel | 120 | 1.0 | 120 | Day tank, half full at departure | AM |\n| Water | 80 | 2.0 | 160 | Fresh, ballast | JR |\n`,
      modified: new Date().toISOString(),
    };
    await boot(page, mock);
    await row(page, "C7801").getByRole("button").first().click();
    await row(page, "Design").getByRole("button").first().click();
    await page.getByRole("button", { name: /Wide table/ }).first().click();
    const body = page.getByTestId("note-body");
    const scroller = body.locator(".note-table-scroll");
    await expect(scroller).toBeVisible();
    expect(await body.locator("th").first().evaluate((el) => getComputedStyle(el).position)).not.toBe("sticky");
    expect(await body.locator("th").first().evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(221);
    await expect(body.getByRole("columnheader", { name: "Mass kg" })).toBeInViewport();
    await shot(page, "18f-wide-table");
    await scroller.evaluate((el) => (el.scrollLeft = el.scrollWidth));
    await expect(body.getByRole("columnheader", { name: "Reviewer" })).toBeInViewport();
    const first0 = await body.locator("th").first().boundingBox();
    expect(first0!.x + first0!.width).toBeLessThan(10);
    await shot(page, "18f-wide-table-scrolled");
  });

  test("round 5: a loose checklist (blank lines between items) keeps each checkbox beside its text, still inert", async ({ page }) => {
    const mock = new Mock();
    mock.notes[RUDDER_PATH].content = '## Checks\n\n- [x] Verify the stock **diameter**\n\n- [ ] Review with <span style="color: #ef6461">class surveyor</span>\n';
    await boot(page, mock);
    await openRudder(page);
    const items = page.locator("li.task-list-item");
    await expect(items).toHaveCount(2);
    for (let n = 0; n < 2; n++) {
      const cb = (await items.nth(n).locator("input[type=checkbox]").boundingBox())!;
      const text = (await items.nth(n).locator(".task-list-content").boundingBox())!;
      expect(Math.abs(cb.y - text.y), `item ${n}`).toBeLessThan(12);
      expect(cb.x + cb.width, `item ${n}`).toBeLessThanOrEqual(text.x + 2);
    }
    const boxes = page.getByRole("checkbox", { name: "Checklist item" });
    await boxes.nth(1).click({ force: true });
    await expect(boxes.nth(1)).not.toBeChecked();
  });

  test("round 6: a checklist item keeps the space between inline elements (**foo** *bar*)", async ({ page }) => {
    const mock = new Mock();
    mock.notes[RUDDER_PATH].content = "- [x] **foo** *bar*\n";
    await boot(page, mock);
    await openRudder(page);
    await expect(page.locator("li.task-list-item .task-list-content")).toHaveText("foo bar");
  });
});

test.describe("Cards view (Google Keep layout)", () => {
  async function bootCards(page: Page) {
    const mock = new Mock();
    Object.assign(mock.notes, cardNotes());
    await boot(page, mock);
    await page.getByRole("tab", { name: "Cards" }).click();
    await expect(page.getByTestId("note-card").first()).toBeVisible();
    return mock;
  }
  const card = (page: Page, title: string) => page.getByTestId("note-card").filter({ hasText: title });

  test("two side-by-side columns with faithful in-order snapshots", async ({ page }) => {
    const mock = await bootCards(page);
    const cards = page.getByTestId("note-card");
    const cols = page.getByTestId("cards-view").locator("> div");
    const a = (await cols.nth(0).getByTestId("note-card").first().boundingBox())!;
    const b = (await cols.nth(1).getByTestId("note-card").first().boundingBox())!;
    expect(b.x).toBeGreaterThan(a.x + a.width - 1);
    expect(Math.abs(a.y - b.y)).toBeLessThan(2);
    expect(a.width).toBeGreaterThan(160);
    for (const c of await cards.all()) {
      const pad = await c.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
      expect(pad).toBeLessThanOrEqual(12);
    }
    await expect(card(page, "Card image first").locator("img")).toHaveCount(1);
    // A buried image stays below the prose that precedes it (never hoisted).
    const buried = card(page, "Card buried image");
    const prose = (await buried.getByText("First paragraph").boundingBox())!;
    const img = buried.locator("img");
    if (await img.count()) expect((await img.boundingBox())!.y).toBeGreaterThan(prose.y);
    const list = card(page, "Card checklist");
    await expect(list.locator('[data-check="done"]')).toHaveCount(1);
    await expect(list.locator('[data-check="open"]')).toHaveCount(2);
    await expect(list.getByText("+2")).toBeVisible();
    await expect(list.getByText("draft")).toBeVisible();
    await expect(card(page, "Card whiteboard").getByText("Whiteboard", { exact: true }).last()).toBeVisible();
    await expect(page.getByText('"elements"')).toHaveCount(0);
    expect(mock.requests.filter((r) => r.url.includes("/api/local-files/"))).toEqual([]);
    await shot(page, "r7-01-notes-cards-view");
  });

  test("tap opens a note; long-press opens its actions; the view persists per space", async ({ page }) => {
    await bootCards(page);
    await card(page, "Card text only").click();
    await expect(page.getByTestId("note-viewer")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("note-card").first()).toBeVisible();
    await card(page, "Card text only").dispatchEvent("contextmenu");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.goBack();
    await page.reload();
    await expect(page.getByRole("tab", { name: "Cards" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("note-card").first()).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("copilot.mobile.notesView.1"))).toBe("cards");
  });

  test("search matches text visible in cards; 360px layout", async ({ page }) => {
    await bootCards(page);
    await page.setViewportSize({ width: 360, height: 760 });
    await expect(page.getByTestId("note-card").first()).toBeVisible();
    await shot(page, "r7-02-notes-cards-360");
    await page.getByRole("searchbox", { name: "Search notes or tags" }).fill("gaskets");
    await expect(page.getByText("1 result")).toBeVisible();
  });
});
