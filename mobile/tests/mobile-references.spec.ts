import { expect, test } from "@playwright/test";

import { answer, bootChat, ChatState, composer, RUDDER as RUDDER_PATH, streamRequests, waitStream } from "./chatRoutes";
import { Mock } from "./fixtures";
import { bootNotes, calls, dialog, shot } from "./helpers";

const RUDDER = "C7801/Design/Rudder stock scantlings.md";

/** Boots with the Co-Pilot routes (the note's linked conversation is the desktop's `th1`), and opens the Rudder note. */
async function openRudder(page: import("@playwright/test").Page, mock = new Mock(), chat = new ChatState().seed()) {
  const out = await bootChat(page, chat, mock, { open: false });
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
    expect(box.height).toBeLessThan(48);
    expect(box.height).toBeGreaterThanOrEqual(44);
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
    expect((await refs.getByRole("button", { name: "Link", exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // TASKS and CONVERSATIONS each have a New.
    const news = refs.getByRole("button", { name: "New", exact: true });
    await expect(news).toHaveCount(2);
    for (const b of await news.all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await shot(page, "m2f3-references-expanded");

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
    await page.getByRole("treeitem").filter({ hasText: "Brief" }).first().getByRole("button").first().click();
    const toggle = page.getByTestId("references-toggle");
    await expect(toggle).toHaveText("References");
    expect((await toggle.boundingBox())!.height).toBeLessThan(48);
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
  test("+ New in CONVERSATIONS starts a fresh chat linked to the note, with the note as context; the note's list gains it", async ({ page }) => {
    const { chat } = await openRudder(page);
    await page.getByTestId("references-toggle").click();
    const refs = page.getByRole("region", { name: "References" });
    const subheader = refs.getByText("CONVERSATIONS").locator("..");
    const newChat = subheader.getByRole("button", { name: "New" });
    expect((await newChat.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await newChat.click();

    await expect(page.getByTestId("copilot-tab")).toBeVisible();
    await expect(page.getByTestId("chat-empty")).toBeVisible();
    await expect(page.getByTestId("context-pill")).toContainText("Context:");
    await expect(page.getByTestId("context-pill")).toContainText("Rudder stock scantlings");
    await shot(page, "m3-13-chat-new-linked");

    await composer(page).fill("What about the skeg?");
    await page.getByRole("button", { name: "Send" }).click();
    await waitStream(page);
    const [req] = await streamRequests(page);
    expect(req.note_path).toBe(RUDDER_PATH);
    await answer(page, { text: "The skeg is fabricated." });
    await expect(page.getByTestId("assistant-bubble")).toContainText("The skeg is fabricated.");
    // Saved linked to the note (and so past the 50-thread cap), beside the desktop's own.
    await expect.poll(() => chat.puts.length).toBeGreaterThan(0);
    const mine = chat.puts[chat.puts.length - 1].threads.find((t: any) => t.entries[0]?.content === "What about the skeg?");
    expect(mine.linkedNotes).toEqual([RUDDER_PATH]);
    expect(chat.puts[chat.puts.length - 1].threads.find((t: any) => t.id === "th1").pinnedBy).toBe("desktop");

    // Back to the note: its conversations now count two.
    await page.goBack();
    await expect(page.getByTestId("viewer-title")).toBeVisible();
    await expect(page.getByTestId("references-toggle")).toContainText("2 chats");
    await expect(refs).toContainText("What about the skeg?");
  });

  test("the draft editor opens a conversation too, after saving its draft, and Back returns to the editor", async ({ page }) => {
    const { mock } = await openRudder(page);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = page.locator("[data-testid=note-editor]:visible");
    await expect(editor.getByLabel("Title")).toBeVisible();
    await editor.getByTestId("references-toggle").click();
    await editor.getByRole("button", { name: /Check rudder scantlings/ }).click();
    await expect(page.getByTestId("copilot-tab")).toBeVisible();
    await expect(page.getByTestId("user-bubble").first()).toContainText("Check the rudder stock scantlings");
    // The editor's own bar is not on the Co-Pilot tab.
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    expect(mock.requests.some((r) => r.url.includes("/api/local-files"))).toBe(false);
    await page.goBack();
    await expect(page.locator("[data-testid=note-editor]:visible").getByLabel("Title")).toBeVisible();
  });
});

test.describe("Note header → Co-Pilot", () => {
  test("viewer: the Co-Pilot button sits left of Edit, opens a chat with the note as context, and sending pins the conversation to the note", async ({ page }) => {
    const { chat } = await openRudder(page);
    const btn = page.locator("[data-testid=note-open-copilot]:visible");
    const edit = page.getByRole("button", { name: "Edit", exact: true });
    const b = (await btn.boundingBox())!;
    const e = (await edit.boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(43.5);
    expect(b.height).toBeGreaterThanOrEqual(43.5);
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
    expect(b.width).toBeGreaterThanOrEqual(43.5);
    expect(b.height).toBeGreaterThanOrEqual(43.5);
    expect(b.x + b.width).toBeLessThanOrEqual(p.x + 0.5);
    await shot(page, "m3-14b-note-editor-copilot-btn");
    await btn.click();
    await expect(page.getByTestId("copilot-tab")).toBeVisible();
    await expect(page.getByTestId("context-pill")).toContainText("Rudder stock scantlings");
    await page.goBack();
    await expect(page.locator("[data-testid=note-editor]:visible").getByLabel("Title")).toBeVisible();
  });
});
