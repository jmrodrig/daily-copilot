import { expect, test } from "@playwright/test";

import { answer, bootChat, ChatState, composer, RUDDER as RUDDER_PATH, streamRequests, waitStream } from "./chatRoutes";
import { Mock } from "./fixtures";
import { bootNotes, calls, dialog, shot } from "./helpers";

const RUDDER = "C7801/Design/Rudder stock scantlings.md";

/** Boots with the Co-Pilot routes (the note's linked conversation is the desktop's `th1`), and opens the Rudder note. */
async function openRudder(page: import("@playwright/test").Page, mock = new Mock(), chat = new ChatState().seed()) {
  const out = await bootChat(page, chat, mock, { open: false });
  await page.getByRole("treeitem").filter({ hasText: "C7801" }).first().getByRole("button").first().click();
  await page.getByRole("treeitem").filter({ hasText: "Design" }).first().getByRole("button").first().click();
  await page.getByRole("treeitem").filter({ hasText: "Rudder stock scantlings" }).first().getByRole("button").first().click();
  await expect(page.getByTestId("viewer-title")).toHaveText("Rudder stock scantlings");
  return out;
}

test.describe("References container", () => {
  test("collapsed by default and subtle, with a summary of counts; expands to tasks, notes and conversations; collapses again", async ({ page }) => {
    const mock = new Mock();
    const { errors } = await openRudder(page, mock);
    const toggle = page.getByTestId("references-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toContainText("References");
    await expect(toggle).toContainText("2 tasks · 2 notes · 1 chat");
    const box = (await toggle.boundingBox())!;
    // Round 6: a compact 32px row.
    expect(box.height).toBeGreaterThanOrEqual(30);
    expect(box.height).toBeLessThanOrEqual(36);
    // Nothing of the old banner.
    await expect(page.getByText("LINKED TASKS")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New task" })).toHaveCount(0);
    await shot(page, "m2f3-references-collapsed");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const refs = page.getByRole("region", { name: "References" });
    await expect(refs).toContainText("TASKS");
    await expect(refs).toContainText("NOTES");
    await expect(refs).toContainText("CONVERSATIONS");
    await expect(refs).toContainText("Order the steel");
    await expect(refs).toContainText("Weekly sync");
    await expect(refs).toContainText("mentions this");
    await expect(refs).toContainText("R5301 brief");
    await expect(refs).toContainText("Check rudder scantlings vs class rules");
    // Read-only: no Link / New buttons anywhere in References.
    await expect(refs.getByRole("button", { name: "Link", exact: true })).toHaveCount(0);
    await expect(refs.getByRole("button", { name: "New", exact: true })).toHaveCount(0);
    await shot(page, "m2f3-references-expanded");
    await shot(page, "r6-01-references-compact");

    // Round 6: no horizontal dividers; a linked task is the same single-line pill a note shows, with no due date.
    const items = refs.locator("li");
    const itemCount = await items.count();
    expect(itemCount).toBeGreaterThanOrEqual(5);
    for (let i = 0; i < itemCount; i++) expect(await items.nth(i).evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("0px");
    const taskPills = refs.locator("li .reference-pill.task");
    expect(await taskPills.count()).toBe(2);
    await expect(taskPills.first()).toContainText("Order the steel");
    await expect(taskPills.first()).toContainText(/\[[A-Z ]+\]/);
    expect((await taskPills.first().boundingBox())!.height).toBeLessThanOrEqual(34);
    await expect(refs).not.toContainText(/overdue/i);

    // A linked task opens its sheet.
    await refs.getByRole("button", { name: /Order the steel/ }).click();
    await expect(dialog(page, "Task 12")).toBeVisible();
    await page.goBack();
    await expect(dialog(page, "Task 12")).toHaveCount(0);

    // A conversation opens in the Co-Pilot tab, the note as its context.
    await refs.getByRole("button", { name: /Check rudder scantlings/ }).click();
    await expect(page.getByTestId("copilot-tab")).toBeVisible();
    await expect(page.getByText("arrives in Milestone 3")).toHaveCount(0);
    await expect(page.getByTestId("assistant-bubble").first()).toContainText("stock diameter");
    await expect(page.getByTestId("user-bubble").first()).toContainText("Check the rudder stock scantlings against the class rules.");
    await expect(page.getByTestId("context-pill")).toContainText("Rudder stock scantlings");
    await expect(page.getByRole("button", { name: "Chat history" })).toBeVisible();
    await shot(page, "m3-12-chat-opened-from-note");
    // Back returns to the note, still open on its References.
    await page.goBack();
    await expect(page.getByTestId("viewer-title")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("CONVERSATIONS")).toHaveCount(0);
    expect(calls(mock, "GET", /^\/api\/notes\/references\?.*Rudder/).length).toBeGreaterThan(0);
    expect(calls(mock, "GET", /\/api\/local-files\//)).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test("tapping a linked note opens that note, and the next note starts collapsed", async ({ page }) => {
    await openRudder(page);
    await page.getByTestId("references-toggle").click();
    await page.getByRole("region", { name: "References" }).getByRole("button", { name: /Weekly sync/ }).click();
    await expect(page.locator('[data-testid=viewer-title]:visible')).toHaveText("Weekly sync");
    await expect(page.locator('[data-testid=references-toggle]:visible')).toHaveAttribute("aria-expanded", "false");
  });

  test("a note with nothing linked shows just References, and None in each section", async ({ page }) => {
    await bootNotes(page);
    await page.getByRole("treeitem").filter({ hasText: "R5301" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Brief" }).first().getByRole("button").first().click();
    const toggle = page.getByTestId("references-toggle");
    await expect(toggle).toHaveText("References");
    expect((await toggle.boundingBox())!.height).toBeLessThanOrEqual(36);
    await shot(page, "m2f3-references-empty-collapsed");
    await toggle.click();
    await expect(page.getByRole("region", { name: "References" }).getByText("None", { exact: true })).toHaveCount(3);
    await shot(page, "m2f3-references-empty");
  });

  test("the draft editor has the same container; a linked note opens after the draft is saved", async ({ page }) => {
    const mock = new Mock();
    mock.references[RUDDER.replace("Rudder stock scantlings", "Stability booklet")] = [];
    await openRudder(page, mock);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = page.locator("[data-testid=note-editor]:visible");
    await expect(editor.getByLabel("Title")).toBeVisible();
    const toggle = editor.getByTestId("references-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toContainText("2 tasks · 2 notes · 1 chat");
    await toggle.click();
    await shot(page, "m2f3-references-editor-expanded");
    await editor.getByRole("button", { name: /R5301 brief/ }).click();
    await expect(page.locator('[data-testid=viewer-title]:visible')).toHaveText("R5301 brief");
  });
});

test.describe("References → Co-Pilot", () => {
  test("CONVERSATIONS is read-only: no + New; tapping a conversation opens it in Co-Pilot", async ({ page }) => {
    await openRudder(page);
    await page.getByTestId("references-toggle").click();
    const refs = page.getByRole("region", { name: "References" });
    await expect(refs.getByRole("button", { name: "New", exact: true })).toHaveCount(0);
    await refs.getByRole("button", { name: /Check rudder scantlings/ }).click();
    await expect(page.getByTestId("copilot-tab")).toBeVisible();
  });
});

test.describe("Note header → Co-Pilot", () => {
  test("viewer: the Co-Pilot button sits left of Edit, opens a chat with the note as context, and sending pins the conversation to the note", async ({ page }) => {
    const { chat } = await openRudder(page);
    const btn = page.locator("[data-testid=note-open-copilot]:visible");
    const edit = page.getByRole("button", { name: "Edit", exact: true });
    const b = (await btn.boundingBox())!;
    const e = (await edit.boundingBox())!;
    expect(b.width).toBeCloseTo(36, 0);
    expect(b.height).toBeCloseTo(36, 0);
    expect(b.x + b.width).toBeLessThanOrEqual(e.x + 0.5);
    await expect(btn).toHaveAttribute("aria-label", "Ask Co-Pilot about this note");
    await shot(page, "m3-14-note-header-copilot-btn");

    await btn.click();
    await expect(page.getByTestId("copilot-tab")).toBeVisible();
    await expect(page.getByTestId("chat-empty")).toBeVisible();
    await expect(page.getByTestId("context-pill")).toContainText("Rudder stock scantlings");
    await composer(page).fill("Summarise this note");
    await page.getByRole("button", { name: "Send" }).click();
    await waitStream(page);
    const [req] = await streamRequests(page);
    expect(req.note_path).toBe(RUDDER_PATH);
    await answer(page, { text: "Summary." });
    await expect.poll(() => chat.puts.length).toBeGreaterThan(0);
    const mine = chat.puts[chat.puts.length - 1].threads.find((t: any) => t.entries[0]?.content === "Summarise this note");
    expect(mine.linkedNotes).toEqual([RUDDER_PATH]);

    await page.goBack();
    await expect(page.getByTestId("viewer-title")).toBeVisible();
    await expect(page.getByTestId("references-toggle")).toContainText("2 chats");
    await page.getByTestId("references-toggle").click();
    await expect(page.getByRole("region", { name: "References" })).toContainText("Summarise this note");
  });

  test("draft editor: the Co-Pilot button sits left of Publish and opens a chat linked to the note", async ({ page }) => {
    await openRudder(page);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = page.locator("[data-testid=note-editor]:visible");
    await expect(editor.getByLabel("Title")).toBeVisible();
    const btn = editor.getByTestId("note-open-copilot");
    const pub = editor.getByRole("button", { name: "Publish" });
    const b = (await btn.boundingBox())!;
    const p = (await pub.boundingBox())!;
    expect(b.width).toBeCloseTo(36, 0);
    expect(b.height).toBeCloseTo(36, 0);
    expect(b.x + b.width).toBeLessThanOrEqual(p.x + 0.5);
    await shot(page, "m3-14b-note-editor-copilot-btn");
    await btn.click();
    await expect(page.getByTestId("copilot-tab")).toBeVisible();
    await expect(page.getByTestId("context-pill")).toContainText("Rudder stock scantlings");
    await page.goBack();
    await expect(page.locator("[data-testid=note-editor]:visible").getByLabel("Title")).toBeVisible();
  });
});
