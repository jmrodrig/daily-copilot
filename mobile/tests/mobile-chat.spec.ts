/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect, test, type Page } from "@playwright/test";

import { answer, ask, assistantEntry, bootChat, BOOKLET, ChatState, composer, EDIT_LONG, EDIT_NEW, EDIT_SMALL, emit, emitRaw, failNextStream, finish, MEETING, openCopilot, RUDDER, sendButton, streamAborts, streamRequests, userEntry, waitStream } from "./chatRoutes";
import { localFileCalls, Mock } from "./fixtures";
import { calls, dialog, nav, shot } from "./helpers";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");
const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");

const feed = (page: Page) => page.getByTestId("chat-feed");
const lastPut = (chat: ChatState) => chat.puts[chat.puts.length - 1];

test.describe("Co-Pilot tab", () => {
  test("empty state: Ashlar mark, starter prompts, context pill, settings row; top controls are 44px, the settings row is compact and sits under the input, and the input is 16px", async ({ page }) => {
    const { errors } = await bootChat(page);
    await expect(page.getByTestId("chat-empty")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Ask Co-Pilot", level: 1 })).toBeVisible();
    const starters = page.getByRole("group", { name: "Saved prompts" }).getByRole("button");
    await expect(starters).toHaveCount(4);
    await expect(starters.first()).toContainText("/prep");
    await expect(starters.first()).toContainText("Draft meeting prep brief");
    await expect(page.getByTestId("context-pill")).toContainText("No note context");
    await expect(page.getByTestId("mode-button")).toHaveText("Ask first");
    await expect(page.getByTestId("model-button")).toContainText("claude-opus-4-6");
    await expect(page.getByTestId("effort-button")).toContainText("Effort: Auto");
    // The Co-Pilot tab is the current one, and the placeholder is gone.
    await expect(nav(page).getByRole("button", { name: "Co-Pilot" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByText("Co-Pilot chat isn't in the mobile app yet")).toHaveCount(0);

    for (const el of [page.getByTestId("context-pill"), page.getByRole("button", { name: "Chat history" }), page.getByRole("button", { name: "New chat" }), page.getByRole("button", { name: "Attach documents, pictures or media" }), sendButton(page)]) {
      const box = (await el.boundingBox())!;
      expect(box.height, await el.innerText().catch(() => "")).toBeGreaterThanOrEqual(35.5);
      expect(box.height).toBeLessThanOrEqual(36.5);
      expect(box.width).toBeGreaterThanOrEqual(35.5);
    }
    // Round 5: the TopBar is 44px with a 32px space switcher; the composer input rests at 36px with a 16px font.
    expect((await page.locator("header.chrome").first().boundingBox())!.height).toBeCloseTo(44, 0);
    expect((await page.getByRole("button", { name: "Switch space" }).boundingBox())!.height).toBeCloseTo(32, 0);
    expect((await composer(page).boundingBox())!.height).toBeLessThanOrEqual(38);
    expect(await composer(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
    // Item A: the settings are a compact row inside the composer, below the input row.
    const comp = (await page.getByTestId("composer").boundingBox())!;
    const inputBox = (await composer(page).boundingBox())!;
    const group = page.getByRole("group", { name: "Chat settings" });
    await expect(page.getByTestId("composer").getByRole("group", { name: "Chat settings" })).toHaveCount(1);
    for (const t of ["mode-button", "model-button", "effort-button"]) {
      const b = (await page.getByTestId(t).boundingBox())!;
      expect(b.height, t).toBeGreaterThanOrEqual(30);
      expect(b.height, t).toBeLessThanOrEqual(36);
      expect(b.y, t).toBeGreaterThanOrEqual(inputBox.y + inputBox.height);
      expect(b.y + b.height, t).toBeLessThanOrEqual(comp.y + comp.height + 0.5);
      expect(b.x + b.width, t).toBeLessThanOrEqual(390 + 0.5);
      expect(await page.getByTestId(t).evaluate((el) => parseFloat(getComputedStyle(el).fontSize)), t).toBeGreaterThanOrEqual(12);
    }
    expect(await group.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    // The empty context pill: no dead left gap, chevron inset from the right border.
    const pill = (await page.getByTestId("context-pill").boundingBox())!;
    const chev = (await page.getByTestId("context-pill").locator("svg").boundingBox())!;
    expect(pill.x + pill.width - (chev.x + chev.width)).toBeGreaterThanOrEqual(10);
    await expect(page.getByTestId("context-pill")).not.toContainText("Context:");
    const label = (await page.getByTestId("context-pill").getByText("No note context").boundingBox())!;
    expect(label.x - pill.x).toBeLessThanOrEqual(14);
    expect(await composer(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
    await expect(sendButton(page)).toBeDisabled();
    await shot(page, "m3-01-chat-empty");

    // A starter fills the composer with its command, ready for the rest of the question.
    await starters.first().click();
    await expect(composer(page)).toHaveValue("/prep ");
    expect(errors).toEqual([]);
  });

  test("the context pill picks a note, clears it, and the last note you were in is a one-tap suggestion", async ({ page }) => {
    await bootChat(page, new ChatState(), new Mock(), { open: false });
    // Look at a note first.
    await page.getByRole("treeitem").filter({ hasText: "C7801" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Design" }).first().getByRole("button").first().click();
    await page.getByRole("treeitem").filter({ hasText: "Rudder stock scantlings" }).first().getByRole("button").first().click();
    await expect(page.getByTestId("viewer-title")).toHaveText("Rudder stock scantlings");
    await openCopilot(page);

    // Nothing is attached silently; the note is offered.
    await expect(page.getByTestId("context-pill")).toContainText("No note context");
    const suggestion = page.getByTestId("context-suggestion");
    await expect(suggestion).toContainText("Use Rudder stock scantlings as context");
    expect((await suggestion.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await suggestion.click();
    await expect(page.getByTestId("context-pill")).toContainText("Context:");
    await expect(page.getByTestId("context-pill")).toContainText("Rudder stock scantlings");
    await expect(page.getByTestId("context-suggestion")).toHaveCount(0);

    // Clear it, then pick another from the picker.
    await page.getByRole("button", { name: "Clear note context" }).click();
    await expect(page.getByTestId("context-pill")).toContainText("No note context");
    await page.getByTestId("context-pill").click();
    const picker = dialog(page, "Note context");
    await picker.getByRole("searchbox", { name: "Find a note" }).fill("weekly sync");
    await picker.getByRole("option", { name: /Weekly sync/ }).click();
    await expect(picker).toHaveCount(0);
    await expect(page.getByTestId("context-pill")).toContainText("Weekly sync");
  });

  test("access mode, model, effort: sheets, a caution tint for Write directly, a Refresh models button, and the choices persist", async ({ page }) => {
    const { chat, mock } = await bootChat(page);
    // Access mode.
    await page.getByTestId("mode-button").click();
    const modeSheet = dialog(page, "Access mode");
    await expect(modeSheet.getByRole("radio")).toHaveCount(3);
    await expect(modeSheet.getByRole("radio", { name: /Ask first/ })).toBeChecked();
    await modeSheet.getByRole("radio", { name: /Write directly/ }).click();
    await expect(modeSheet).toHaveCount(0);
    await expect(page.getByTestId("mode-button")).toContainText("Write directly");
    expect(await page.getByTestId("mode-button").evaluate((el) => getComputedStyle(el).color)).toBe("rgb(245, 158, 75)");
    expect(await page.evaluate(() => localStorage.getItem("copilot.accessMode"))).toBe("write_directly");
    await page.getByTestId("mode-button").click();
    await shot(page, "m3-06b-chat-mode-sheet");
    await dialog(page, "Access mode").getByRole("radio", { name: /Ask first/ }).click();

    // Model: grouped as on the desktop, Refresh models adds the new ones.
    await page.getByTestId("model-button").click();
    const modelSheet = dialog(page, "Model");
    await expect(modelSheet).toContainText("CLAUDE AGENT");
    await expect(modelSheet).toContainText("Local CLI · No API");
    await expect(modelSheet).toContainText("GEMINI AGENT");
    await expect(modelSheet).toContainText("Gemini API");
    await expect(modelSheet.getByRole("radio", { name: "claude-opus-4-6" })).toBeChecked();
    await expect(modelSheet.getByRole("radio", { name: "gemini-2.5-pro" })).toBeVisible();
    await expect(modelSheet.getByRole("radio", { name: "gemini-3-pro" })).toHaveCount(0);
    await shot(page, "m3-06-chat-settings-sheets");
    await modelSheet.getByRole("button", { name: "Refresh models" }).click();
    await expect(modelSheet.getByRole("radio", { name: "gemini-3-pro" })).toBeVisible();
    expect(chat.refreshCalls).toBe(1);
    expect(calls(mock, "POST", /^\/api\/models\/refresh/)).toHaveLength(1);
    await modelSheet.getByRole("radio", { name: "gemini-2.5-pro" }).click();
    await expect(page.getByTestId("model-button")).toContainText("gemini-2.5-pro");
    expect(await page.evaluate(() => localStorage.getItem("copilot_chat_model"))).toBe("gemini-2.5-pro");

    // Effort.
    await page.getByTestId("effort-button").click();
    const effortSheet = dialog(page, "Effort");
    await expect(effortSheet.getByRole("radio")).toHaveCount(4);
    await effortSheet.getByRole("radio", { name: /High/ }).click();
    await expect(page.getByTestId("effort-button")).toContainText("Effort: High");
    expect(await page.evaluate(() => localStorage.getItem("copilot_reasoning_effort"))).toBe("high");

    // All three come back after a reload.
    await page.reload();
    await openCopilot(page);
    await expect(page.getByTestId("mode-button")).toHaveText("Ask first");
    await expect(page.getByTestId("model-button")).toContainText("gemini-2.5-pro");
    await expect(page.getByTestId("effort-button")).toContainText("Effort: High");
  });

  test("a streaming turn: thought and tool pills go live, the markdown streams in, and the activity collapses afterwards", async ({ page }) => {
    const { chat, mock, errors } = await bootChat(page);
    await ask(page, "What is still open on the freeboard check?");
    await waitStream(page);

    // The question is in the feed at once, and the request is the desktop's own.
    await expect(page.getByTestId("user-bubble")).toContainText("What is still open on the freeboard check?");
    const [req] = await streamRequests(page);
    expect(req.cad_mode).toBe(false);
    expect(req.reasoning_effort).toBeNull();
    expect(req.access_mode).toBe("ask_first");
    expect(req.space_id).toBe(1);
    expect(req.note_path).toBeNull();
    expect(req.messages).toHaveLength(1);
    expect(req.messages[0]).toMatchObject({ role: "user", content: "What is still open on the freeboard check?", attachments: [] });
    // The Stop button replaces Send while it answers.
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();

    await emit(page, [
      { type: "thought", subject: "Reading the stability booklet", text: "Checking what is open." },
      { type: "tool_start", id: "t1", name: "search_notes", arguments: { query: "C7801 stability" } },
      { type: "tool_start", id: "t2", name: "list_tasks", arguments: { project: "C7801" } },
      { type: "tool_end", id: "t1", name: "search_notes", ok: true },
    ]);
    await expect(page.getByTestId("thought")).toContainText("Reading the stability booklet");
    await shot(page, "m3-02b-chat-thinking-tools");
    const pills = page.getByTestId("tool-pill");
    await expect(pills).toHaveCount(2);
    await expect(pills.nth(0)).toHaveAttribute("data-status", "ok");
    await expect(pills.nth(0)).toContainText('Searching notes: "C7801 stability"');
    await expect(pills.nth(1)).toHaveAttribute("data-status", "running");
    await expect(pills.nth(1)).toContainText('Checking tasks: "C7801"');
    await emit(page, [{ type: "tool_end", id: "t2", name: "list_tasks", ok: true }]);
    await expect(pills.nth(1)).toHaveAttribute("data-status", "ok");

    // The answer, in pieces, one line cut across two chunks.
    const text = "Two items are **open**:\n\n| Item | State |\n| --- | --- |\n| Hatch angle | open |\n\nLightship $M_L = 6500$ kg. Source: Y:\\Projects\\C7801\\Stability\\GZ_rev3.xlsx";
    const line = JSON.stringify({ type: "text_delta", delta: text });
    const cut = line.indexOf("Hatch");
    await emitRaw(page, line.slice(0, cut));
    await page.waitForTimeout(80);
    await emitRaw(page, `${line.slice(cut)}\n`);
    const live = page.getByTestId("live-turn");
    await expect(live.getByRole("table")).toBeVisible();
    await expect(live.locator(".katex").first()).toBeVisible();
    await expect(live.locator(".inert-path")).toContainText("Y:\\Projects\\C7801\\Stability\\GZ_rev3.xlsx");
    await expect(page.getByTestId("thought")).toHaveCount(0);
    await shot(page, "m3-02-chat-streaming-activity");

    await emit(page, [{ type: "done", response: { reply: text, proposed_edits: [], written_paths: [], tool_calls: [{ name: "search_notes", arguments: { query: "C7801 stability" }, ok: true }, { name: "list_tasks", arguments: { project: "C7801" }, ok: true }] } }]);
    await finish(page);
    await expect(page.getByTestId("live-turn")).toHaveCount(0);
    const bubble = page.getByTestId("assistant-bubble");
    await expect(bubble.getByRole("table")).toBeVisible();
    await expect(bubble.locator(".katex").first()).toBeVisible();
    await expect(bubble.locator(".inert-path")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();

    // The activity is a collapsed line, `AGENT ACTIVITY · 2 STEPS`, that opens to the calls.
    const activity = page.getByTestId("agent-activity").getByRole("button");
    await expect(activity).toContainText("AGENT ACTIVITY · 2 STEPS");
    await expect(activity).toHaveAttribute("aria-expanded", "false");
    expect((await activity.boundingBox())!.height).toBeLessThanOrEqual(30);
    await shot(page, "r5-01-copilot-compact");
    await expect(page.getByTestId("tool-pill")).toHaveCount(0);
    await activity.click();
    await expect(page.getByTestId("tool-pill")).toHaveCount(2);

    // Saved as a conversation the desktop shares: the thread, titled from the question.
    await expect.poll(() => chat.puts.length).toBeGreaterThan(0);
    const saved = lastPut(chat).threads[0];
    expect(saved.title).toBe("What is still open on the freeboard check?");
    expect(saved.entries.map((e: any) => e.role)).toEqual(["user", "assistant"]);
    expect(saved.entries[1].toolCalls).toHaveLength(2);
    expect(saved.entries[1].content).toContain("Two items are **open**");
    expect(lastPut(chat).active_id).toBe(saved.id);
    // A server path stays inert text: nothing read it, nothing fetched its metadata.
    expect(localFileCalls(mock)).toHaveLength(0);
    expect(calls(mock, "GET", /^\/api\/url-metadata/)).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test("effort and model other than the defaults go in the request; a second question carries the history", async ({ page }) => {
    await bootChat(page);
    await page.getByTestId("effort-button").click();
    await dialog(page, "Effort").getByRole("radio", { name: /Medium/ }).click();
    await page.getByTestId("model-button").click();
    await dialog(page, "Model").getByRole("radio", { name: "gemini-2.5-flash" }).click();
    await ask(page, "First question");
    await waitStream(page, 1);
    await answer(page, { text: "First answer" }, 0);
    await expect(page.getByTestId("assistant-bubble")).toContainText("First answer");
    await ask(page, "Second question");
    await waitStream(page, 2);
    const [first, second] = await streamRequests(page);
    expect(first.reasoning_effort).toBe("medium");
    expect(first.model).toBe("gemini-2.5-flash");
    expect(first.cad_mode).toBe(false);
    expect(second.messages.map((m: any) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(second.messages[1].content).toBe("First answer");
    await answer(page, { text: "Second answer" }, 1);
    await expect(page.getByTestId("assistant-bubble")).toHaveCount(2);
  });

  test("Stop aborts the stream, keeps what streamed so far, and the composer is free again", async ({ page }) => {
    const { chat } = await bootChat(page);
    await ask(page, "Summarise the weekly");
    await waitStream(page);
    await emit(page, [{ type: "tool_start", id: "t1", name: "search_notes", arguments: { query: "weekly" } }, { type: "text_delta", delta: "The weekly covered the **rudder** review" }]);
    await expect(page.getByTestId("live-turn")).toContainText("The weekly covered the rudder review");
    await page.getByRole("button", { name: "Stop" }).click();
    await expect.poll(() => streamAborts(page)).toBe(1);
    await expect(page.getByTestId("live-turn")).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByTestId("assistant-bubble")).toContainText("The weekly covered the rudder review");
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    await composer(page).fill("Carry on");
    await expect(sendButton(page)).toBeEnabled();
    await expect.poll(() => chat.puts.length).toBeGreaterThan(0);
    expect(lastPut(chat).threads[0].entries[1].content).toBe("The weekly covered the **rudder** review");
  });

  test("Stop before anything streams keeps the question, with no error", async ({ page }) => {
    await bootChat(page);
    await ask(page, "Anything open?");
    await waitStream(page);
    await page.getByRole("button", { name: "Stop" }).click();
    await expect.poll(() => streamAborts(page)).toBe(1);
    await expect(page.getByTestId("user-bubble")).toContainText("Anything open?");
    await expect(page.getByTestId("assistant-bubble")).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
  });

  test("a failed request shows the server's message and puts the question back in the composer", async ({ page }) => {
    const { chat } = await bootChat(page, new ChatState().seed());
    await page.getByRole("button", { name: "Chat history" }).click();
    await dialog(page, "Chat history").getByRole("button", { name: /^Weekly prep for C7801/ }).click();
    await expect(page.getByTestId("assistant-entry")).toHaveCount(1);
    await failNextStream(page, 500, "model overloaded, try again");
    await ask(page, "Follow up on the prep");
    await expect(page.getByRole("alert")).toContainText("model overloaded, try again");
    await expect(composer(page)).toHaveValue("Follow up on the prep");
    // No dangling question in the thread.
    await expect(page.getByTestId("user-bubble")).toHaveCount(1);
    await page.getByRole("button", { name: "Dismiss error" }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect.poll(() => chat.puts.length).toBeGreaterThan(0);
    expect(chat.threads.find((t) => t.id === "th2").entries).toHaveLength(2);
  });

  test("slash menu: SPACE PROMPTS above the composer, filtered as you type; the command is a badge and the instruction is sent", async ({ page }) => {
    await bootChat(page);
    const input = composer(page);
    await input.fill("/");
    const menu = page.getByRole("listbox", { name: "Slash commands" });
    await expect(menu).toBeVisible();
    await expect(menu).toContainText("SPACE PROMPTS");
    const options = menu.getByRole("option");
    await expect(options).toHaveCount(4);
    for (let i = 0; i < 4; i++) expect((await options.nth(i).boundingBox())!.height).toBeGreaterThanOrEqual(55.5);
    await expect(options.first()).toContainText("/prep");
    await expect(options.first()).toContainText("Draft meeting prep brief");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await shot(page, "m3-04-chat-slash-menu");
    // The menu sits above the composer, not over it.
    const menuBox = (await menu.boundingBox())!;
    const inputBox = (await input.boundingBox())!;
    expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(inputBox.y);

    await input.fill("/r");
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText("/rcd");
    await input.fill("/zzz");
    await expect(menu).toHaveCount(0);

    await input.fill("/p");
    await options.first().click();
    await expect(input).toHaveValue("/prep ");
    await expect(menu).toHaveCount(0);
    await input.pressSequentially("the weekly");
    await sendButton(page).click();
    await waitStream(page);
    const [req] = await streamRequests(page);
    expect(req.messages[0].content).toContain("[Saved prompt /prep]");
    expect(req.messages[0].content).toContain("Draft a prep brief for the meeting described below.");
    expect(req.messages[0].content).toContain("User input: the weekly");
    // The bubble shows the command as a badge and what the user typed, not the instruction.
    const bubble = page.getByTestId("user-bubble");
    await expect(bubble.getByTestId("command-badge")).toHaveText("/prep");
    await expect(bubble).toContainText("the weekly");
    await expect(bubble).not.toContainText("Draft a prep brief");
  });

  test("Ask first: a proposed edit shows a +N −M diff; Approve & Save writes it and offers the note; the Notes tab sees it", async ({ page }) => {
    const { mock, chat } = await bootChat(page);
    await ask(page, "Prep the agenda");
    await waitStream(page);
    await answer(page, { text: "Here is the agenda edit.", edits: [EDIT_SMALL] });
    const card = page.getByTestId("proposed-edit");
    await expect(card).toHaveAttribute("data-state", "pending");
    await expect(card).toContainText("PROPOSED NOTE EDIT");
    await expect(card).toContainText("+2");
    await expect(card).toContainText("−1");
    await expect(card).toContainText("C7801/Meetings/2026-10-16.md");
    await expect(card.locator('[data-diff="add"]')).toHaveCount(2);
    await expect(card.locator('[data-diff="del"]')).toHaveCount(1);
    await expect(card.locator('[data-diff="del"]')).toContainText("Freeboard check (task #14)");
    const approve = card.getByRole("button", { name: "Approve & Save" });
    const reject = card.getByRole("button", { name: "Reject" });
    expect((await approve.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    expect((await reject.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await shot(page, "m3-03-chat-edit-approval");

    await approve.click();
    await expect(card).toHaveAttribute("data-state", "applied");
    const open = card.getByRole("button", { name: "Saved · Open note" });
    await expect(open).toBeVisible();
    expect(chat.applied).toHaveLength(1);
    expect(chat.applied[0]).toEqual({ space_id: 1, path: EDIT_SMALL.path, content: EDIT_SMALL.content, frontmatter: EDIT_SMALL.frontmatter, base_hash: "hash-1" });
    expect(mock.notes[EDIT_SMALL.path].content).toBe(EDIT_SMALL.content);
    // The state is saved with the conversation.
    await expect.poll(() => lastPut(chat)?.threads[0].entries[1].edits[0].status.state).toBe("applied");

    await open.click();
    // A draft opens in the editor.
    await expect(page.locator("[data-testid=note-viewer]:visible, [data-testid=note-editor]:visible")).toContainText("Confirm fwd hatch downflooding angle");
    // Back returns to the chat, where it was.
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByTestId("copilot-tab")).toBeVisible();
    await expect(page.getByTestId("proposed-edit")).toHaveAttribute("data-state", "applied");
  });

  test("Reject marks the edit and sends nothing; a proposed new note says so", async ({ page }) => {
    const { chat } = await bootChat(page);
    await ask(page, "Draft a prep brief");
    await waitStream(page);
    await answer(page, { text: "Here you go.", edits: [EDIT_NEW] });
    const card = page.getByTestId("proposed-edit");
    await expect(card).toContainText("PROPOSED NEW NOTE");
    await expect(card).toContainText("+7");
    await card.getByRole("button", { name: "Reject" }).click();
    await expect(card).toHaveAttribute("data-state", "rejected");
    await expect(card.getByText("Rejected", { exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Approve & Save" })).toHaveCount(0);
    expect(chat.applied).toHaveLength(0);
    await expect.poll(() => lastPut(chat)?.threads[0].entries[1].edits[0].status.state).toBe("rejected");
  });

  test("a long diff collapses to 14 rows with Show full diff / Collapse", async ({ page }) => {
    await bootChat(page);
    await ask(page, "Revise the booklet");
    await waitStream(page);
    await answer(page, { text: "Revised.", edits: [EDIT_LONG] });
    const card = page.getByTestId("proposed-edit");
    await expect(card).toContainText(BOOKLET);
    // Fourteen rows (changed lines and the folds between them) show at first.
    const rows = card.getByRole("group", { name: "Changes" }).locator("> div");
    await expect(rows).toHaveCount(14);
    const toggle = card.getByRole("button", { name: /Show full diff/ });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await toggle.click();
    expect(await rows.count()).toBeGreaterThan(14);
    await expect(card.getByRole("button", { name: "Collapse" })).toHaveAttribute("aria-expanded", "true");
    await card.getByRole("button", { name: "Collapse" }).click();
    await expect(rows).toHaveCount(14);
  });

  test("409 Conflict: says the note changed on disk, offers no retry, and Dismiss rejects it; another failure offers Try again", async ({ page }) => {
    const { chat } = await bootChat(page);
    await ask(page, "Edit the agenda");
    await waitStream(page);
    await answer(page, { text: "Proposed.", edits: [EDIT_SMALL] });
    const card = page.getByTestId("proposed-edit");
    chat.applyStatus = 409;
    await card.getByRole("button", { name: "Approve & Save" }).click();
    await expect(card).toHaveAttribute("data-state", "error");
    await expect(card.getByRole("alert")).toContainText("changed on disk");
    await expect(card.getByRole("alert")).toContainText("Ask Co-Pilot again");
    await expect(card.getByRole("button", { name: /Approve|Try again/ })).toHaveCount(0);
    await shot(page, "m3-03b-chat-edit-conflict");
    await card.getByRole("button", { name: "Dismiss" }).click();
    await expect(card).toHaveAttribute("data-state", "rejected");

    // A different failure can be retried.
    await ask(page, "Edit it again");
    await waitStream(page, 2);
    await answer(page, { text: "Proposed again.", edits: [{ ...EDIT_SMALL, base_hash: "hash-3" }] }, 1);
    const second = page.getByTestId("proposed-edit").nth(1);
    chat.applyStatus = 500;
    await second.getByRole("button", { name: "Approve & Save" }).click();
    await expect(second.getByRole("alert")).toContainText("Couldn't save: disk full");
    chat.applyStatus = 200;
    await second.getByRole("button", { name: "Try again" }).click();
    await expect(second).toHaveAttribute("data-state", "applied");
  });

  test("Write directly: written notes are chips that open the note, and the Notes tab refreshes", async ({ page }) => {
    const { mock } = await bootChat(page);
    await page.getByTestId("mode-button").click();
    await dialog(page, "Access mode").getByRole("radio", { name: /Write directly/ }).click();
    await ask(page, "Add the line to the loose thought");
    await waitStream(page);
    const [req] = await streamRequests(page);
    expect(req.access_mode).toBe("write_directly");
    mock.notes["Inbox/Loose thought.md"].content = "Maybe use a different alloy.\n\nAdded by Co-Pilot.\n";
    await answer(page, { text: "Added the line.", written: ["Inbox/Loose thought.md"], tools: [{ id: "w1", name: "write_note", arguments: { path: "Inbox/Loose thought.md" } }] });
    const chip = page.getByRole("button", { name: /Wrote Loose thought/ });
    await expect(chip).toBeVisible();
    expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await chip.click();
    await expect(page.locator("[data-testid=note-editor]:visible, [data-testid=note-viewer]:visible")).toContainText("Added by Co-Pilot.");
  });

  test("history: All / Linked, open, rename, link notes, delete; the desktop's fields survive every save", async ({ page }) => {
    const chat = new ChatState().seed({ applying: true });
    const { errors } = await bootChat(page, chat);
    // The conversation last open on the desktop is what opens, an unfinished save back to waiting.
    await page.getByRole("button", { name: "Chat history" }).click();
    const sheet = dialog(page, "Chat history");
    await expect(sheet.getByTestId("thread-row")).toHaveCount(3);
    await expect(sheet.getByRole("tab", { name: /All/ })).toContainText("3");
    await expect(sheet.getByRole("tab", { name: /Linked/ })).toContainText("1");
    await expect(sheet.getByTestId("thread-row").first()).toContainText("Check rudder scantlings vs class rules");
    await expect(sheet.getByTestId("thread-row").first()).toContainText("4 msgs");
    await expect(sheet.getByLabel("1 linked note")).toBeVisible();
    await shot(page, "m3-05-chat-history-sheet");
    await sheet.getByRole("tab", { name: /Linked/ }).click();
    await expect(sheet.getByTestId("thread-row")).toHaveCount(1);
    await sheet.getByRole("tab", { name: /All/ }).click();

    // Open the unlinked one: its unfinished edit is back to pending.
    await sheet.getByRole("button", { name: /^Weekly prep for C7801/ }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("user-bubble").getByTestId("command-badge")).toHaveText("/prep");
    await expect(page.getByTestId("proposed-edit")).toHaveAttribute("data-state", "pending");
    await expect(page.getByTestId("proposed-edit").getByRole("button", { name: "Approve & Save" })).toBeVisible();

    // Rename.
    await page.getByRole("button", { name: "Chat history" }).click();
    await sheet.getByRole("button", { name: "Actions for Old thread about the keel" }).click();
    await dialog(page, "Conversation actions").getByRole("button", { name: "Rename" }).click();
    const rename = dialog(page, "Rename conversation");
    await rename.getByRole("textbox", { name: "Name" }).fill("Keel plate order");
    await rename.getByRole("button", { name: "Rename" }).click();
    await expect(sheet.getByTestId("thread-row").filter({ hasText: "Keel plate order" })).toHaveCount(1);
    await expect.poll(() => lastPut(chat)?.threads.find((t: any) => t.id === "th3")?.title).toBe("Keel plate order");

    // Everything the desktop put on the thread is still there.
    const th1 = lastPut(chat).threads.find((t: any) => t.id === "th1");
    expect(th1.pinnedBy).toBe("desktop");
    expect(th1.linkedNotes).toEqual([RUDDER]);
    expect(th1.entries[1].checkins[0].comment).toBe("desktop vault check-in");
    expect(th1.entries[1].checkins[0].status).toEqual({ state: "pending" });
    expect(th1.entries).toHaveLength(4);

    // Link notes: PATCH, then the row shows the link.
    await sheet.getByRole("button", { name: "Actions for Keel plate order" }).click();
    await dialog(page, "Conversation actions").getByRole("button", { name: "Link notes" }).click();
    const link = dialog(page, "Link notes");
    await link.getByRole("searchbox", { name: "Find a note" }).fill("weekly");
    await link.getByRole("checkbox", { name: /Weekly sync/ }).click();
    await link.getByRole("button", { name: /Apply/ }).click();
    await expect.poll(() => chat.patches.length).toBe(1);
    expect(chat.patches[0]).toEqual({ id: "th3", body: { space_id: 1, linked_notes: [MEETING] } });
    await expect(sheet.getByTestId("thread-row").filter({ hasText: "Keel plate order" }).getByLabel("1 linked note")).toBeVisible();
    await expect(sheet.getByRole("tab", { name: /Linked/ })).toContainText("2");

    // Delete.
    await sheet.getByRole("button", { name: "Actions for Keel plate order" }).click();
    await dialog(page, "Conversation actions").getByRole("button", { name: "Delete" }).click();
    const confirm = dialog(page, "Delete this conversation?");
    await expect(confirm).toContainText("Keel plate order");
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(sheet.getByTestId("thread-row")).toHaveCount(2);
    await expect.poll(() => lastPut(chat).threads.map((t: any) => t.id)).toEqual(["th1", "th2"]);
    // Unlinked threads past 50 are trimmed; linked ones never are (see the next test).
    expect(errors).toEqual([]);
  });

  test("the 50-thread cap trims unlinked conversations only", async ({ page }) => {
    const chat = new ChatState();
    chat.threads = [
      ...Array.from({ length: 55 }, (_, i) => ({ id: `u${i}`, title: `Unlinked ${i}`, createdAt: 1000 + i, updatedAt: 1000 + i, entries: [userEntry(`q${i}`), assistantEntry("a")] })),
      ...Array.from({ length: 3 }, (_, i) => ({ id: `l${i}`, title: `Linked ${i}`, createdAt: 1, updatedAt: 1 + i, linkedNotes: [RUDDER], entries: [userEntry("q"), assistantEntry("a")] })),
    ];
    await bootChat(page, chat);
    await page.getByRole("button", { name: "Chat history" }).click();
    const sheet = dialog(page, "Chat history");
    await expect(sheet.getByRole("tab", { name: /All/ })).toContainText("53");
    await expect(sheet.getByRole("tab", { name: /Linked/ })).toContainText("3");
  });

  test("attachments: photo and PDF upload as chips, can be removed, and go with the question; failures retry", async ({ page }) => {
    const { mock, chat } = await bootChat(page);
    await page.getByRole("button", { name: "Attach documents, pictures or media" }).click();
    const menu = page.getByRole("menu", { name: "Attach" });
    await expect(menu.getByRole("menuitem")).toHaveText(["Take photo", "Photo library", "Attach file / PDF"]);
    for (const item of await menu.getByRole("menuitem").all()) expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    expect(await page.getByTestId("attach-camera").getAttribute("capture")).toBe("environment");
    expect(await page.getByTestId("attach-file").getAttribute("accept")).toBe("application/pdf,text/*,image/*");
    await menu.getByRole("menuitem", { name: "Photo library" }).click();
    await expect(menu).toHaveCount(0);

    await page.getByTestId("attach-library").setInputFiles({ name: "hull.png", mimeType: "image/png", buffer: PNG });
    await page.getByTestId("attach-file").setInputFiles([{ name: "weights_revC.pdf", mimeType: "application/pdf", buffer: PDF_BYTES }, { name: "extra.pdf", mimeType: "application/pdf", buffer: PDF_BYTES }]);
    const chips = page.getByTestId("pending-attachment");
    await expect(chips).toHaveCount(3);
    await expect(chips.first()).toContainText("hull.png");
    await expect(chips.nth(1)).toContainText("weights_revC.pdf");
    await expect(page.locator('[data-testid=pending-attachment][data-status=done]')).toHaveCount(3);
    expect(calls(mock, "POST", /^\/api\/notes\/image$/)).toHaveLength(3);
    // Remove one.
    await page.getByRole("button", { name: "Remove extra.pdf" }).click();
    await expect(chips).toHaveCount(2);
    // A question with attachments alone is a question.
    await expect(sendButton(page)).toBeEnabled();
    await composer(page).fill("Check these");
    await sendButton(page).click();
    await waitStream(page);
    const [req] = await streamRequests(page);
    expect(req.messages[0].attachments).toEqual([
      expect.objectContaining({ name: "hull.png", url: "/api/notes/image/uploaded.svg?space_id=1", content_type: expect.stringMatching(/^image\x2f/) }),
      expect.objectContaining({ name: "weights_revC.pdf", url: "/api/notes/image/uploaded.svg?space_id=1", content_type: "application/pdf" }),
    ]);
    // The bubble: a thumbnail that opens the image, and a file pill.
    const bubble = page.getByTestId("user-bubble");
    await expect(bubble.getByRole("img", { name: "hull.png" })).toBeVisible();
    await expect(bubble).toContainText("weights_revC.pdf");
    await expect(chips).toHaveCount(0);
    await bubble.getByRole("button", { name: "Open hull.png" }).click();
    await expect(page.getByRole("dialog", { name: /hull.png|image/i }).first()).toBeVisible();
    await page.goBack();
    await answer(page, { text: "Looked at both." });
    await expect(page.getByTestId("assistant-bubble")).toContainText("Looked at both.");
    await expect.poll(() => lastPut(chat)?.threads[0].entries[0].attachments?.length).toBe(2);

    // Nothing touched a server path.
    expect(localFileCalls(mock)).toHaveLength(0);

    // A failed upload stays on screen with Retry; Send waits for it.
    await page.route("**/api/notes/image", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "storage full" }) }));
    await page.getByTestId("attach-file").setInputFiles({ name: "spec.pdf", mimeType: "application/pdf", buffer: PDF_BYTES });
    const failed = page.locator("[data-testid=pending-attachment][data-status=failed]");
    await expect(failed).toContainText("spec.pdf");
    await composer(page).fill("Retry me");
    await expect(sendButton(page)).toBeDisabled();
    await page.unroute("**/api/notes/image");
    await failed.getByRole("button", { name: "Retry" }).click();
    await expect(page.locator("[data-testid=pending-attachment][data-status=done]")).toHaveCount(1);
    await expect(sendButton(page)).toBeEnabled();
  });

  test("offline: Send is disabled with a clear line, and nothing is sent", async ({ page, context }) => {
    await bootChat(page);
    await composer(page).fill("Is anyone there?");
    await expect(sendButton(page)).toBeEnabled();
    await context.setOffline(true);
    await expect(page.getByTestId("offline-hint")).toContainText("Offline", { timeout: 20000 });
    await expect(page.getByTestId("offline-hint")).toContainText("can't answer");
    await expect(sendButton(page)).toBeDisabled();
    await shot(page, "m3-11-chat-offline");
    expect(await streamRequests(page)).toHaveLength(0);
    await context.setOffline(false);
    await expect(sendButton(page)).toBeEnabled({ timeout: 15000 });
  });

  test("the chat stays mounted: a slow stream finishes while Tasks is open, and the answer is there on return", async ({ page }) => {
    const { chat } = await bootChat(page);
    await ask(page, "Take your time");
    await waitStream(page);
    await emit(page, [{ type: "text_delta", delta: "Working on it, " }]);
    await expect(page.getByTestId("live-turn")).toContainText("Working on it");
    await nav(page).getByRole("button", { name: "Tasks" }).click();
    await expect(page.getByTestId("tasks-tab")).toBeVisible();
    await expect(page.getByTestId("copilot-tab")).toBeHidden();
    await expect(page.getByTestId("copilot-tab")).toBeAttached();
    await emit(page, [{ type: "text_delta", delta: "and here is the rest." }]);
    await emit(page, [{ type: "done", response: { reply: "Working on it, and here is the rest.", proposed_edits: [], written_paths: [], tool_calls: [] } }]);
    await finish(page);
    await nav(page).getByRole("button", { name: "Co-Pilot" }).click();
    await expect(page.getByTestId("assistant-bubble")).toContainText("Working on it, and here is the rest.");
    expect(await streamRequests(page)).toHaveLength(1);
    expect(await streamAborts(page)).toBe(0);
    await expect.poll(() => chat.puts.length).toBeGreaterThan(0);
  });

  test("the answer carries on when the tab is left mid-stream, then Jump to latest returns to the end of a long conversation", async ({ page }) => {
    const chat = new ChatState();
    chat.threads = [
      {
        id: "long",
        title: "A long one",
        createdAt: 1,
        updatedAt: Date.now(),
        entries: Array.from({ length: 14 }, (_, i) => (i % 2 === 0 ? userEntry(`Question number ${i / 2 + 1}`) : assistantEntry(`Answer number ${(i + 1) / 2}.\n\n${"A fairly long paragraph of text for the answer. ".repeat(8)}`))),
      },
    ];
    chat.activeId = "long";
    await bootChat(page, chat);
    const el = feed(page);
    await expect(page.getByTestId("assistant-bubble").last()).toBeVisible();
    // It opens at the end.
    await expect.poll(() => el.evaluate((n) => n.scrollHeight - n.scrollTop - n.clientHeight)).toBeLessThan(8);
    await expect(page.getByRole("button", { name: "Jump to latest" })).toHaveCount(0);
    await el.evaluate((n) => (n.scrollTop = 0));
    const jump = page.getByRole("button", { name: "Jump to latest" });
    await expect(jump).toBeVisible();
    expect((await jump.boundingBox())!.width).toBeGreaterThanOrEqual(43.5);
    // A new question jumps to the end again, but scrolling up during the stream stops the follow.
    await jump.click();
    await expect.poll(() => el.evaluate((n) => n.scrollHeight - n.scrollTop - n.clientHeight)).toBeLessThan(8);
    await ask(page, "One more");
    await waitStream(page);
    await emit(page, [{ type: "text_delta", delta: "Streaming line one\n\n".repeat(12) }]);
    await expect(page.getByTestId("live-turn")).toBeVisible();
    await expect.poll(() => el.evaluate((n) => n.scrollHeight - n.scrollTop - n.clientHeight)).toBeLessThan(8);
    await el.evaluate((n) => (n.scrollTop = n.scrollTop - 400));
    const where = await el.evaluate((n) => n.scrollTop);
    await emit(page, [{ type: "text_delta", delta: "Streaming line two\n\n".repeat(12) }]);
    await page.waitForTimeout(150);
    expect(await el.evaluate((n) => n.scrollTop)).toBe(where);
    await expect(jump).toBeVisible();
    await answer(page, { text: "Done." });
  });

  test("a conversation survives a reload: it comes back from the shared history", async ({ page }) => {
    const { chat } = await bootChat(page);
    await ask(page, "Remember this question");
    await waitStream(page);
    await answer(page, { text: "Remembered." });
    await expect.poll(() => chat.puts.length).toBeGreaterThan(0);
    await expect.poll(() => lastPut(chat).threads[0].entries.length).toBe(2);
    await page.reload();
    await openCopilot(page);
    await expect(page.getByTestId("user-bubble")).toContainText("Remember this question");
    await expect(page.getByTestId("assistant-bubble")).toContainText("Remembered.");
  });

  test("a context note goes to the model as note_path and as the question's context", async ({ page }) => {
    await bootChat(page);
    await page.getByTestId("context-pill").click();
    await dialog(page, "Note context").getByRole("option", { name: /Stability booklet/ }).click();
    await ask(page, "What is left?");
    await waitStream(page);
    const [req] = await streamRequests(page);
    expect(req.note_path).toBe(BOOKLET);
    expect(req.messages[0].content).toContain(`[The user is looking at the note ${BOOKLET}]`);
  });

  test("a context note shows an Open button before the clear ×; it opens the note and Back returns to Co-Pilot", async ({ page }) => {
    await bootChat(page);
    await expect(page.getByTestId("open-context-note")).toHaveCount(0);
    await page.getByTestId("context-pill").click();
    await dialog(page, "Note context").getByRole("option", { name: /Rudder stock scantlings/ }).click();
    const open = page.getByTestId("open-context-note");
    const clear = page.getByRole("button", { name: "Clear note context" });
    await expect(open).toHaveAttribute("aria-label", "Open Rudder stock scantlings");
    const o = (await open.boundingBox())!;
    const c = (await clear.boundingBox())!;
    const pill = (await page.getByTestId("context-pill").boundingBox())!;
    expect(o.height).toBeGreaterThanOrEqual(35.5);
    expect(o.x + o.width).toBeLessThanOrEqual(c.x + 0.5);
    expect(o.x).toBeGreaterThanOrEqual(pill.x + pill.width - 0.5);
    expect(c.height).toBeGreaterThanOrEqual(35.5);
    await expect(page.getByTestId("context-pill")).toContainText("Rudder stock scantlings");
    await shot(page, "m3-15-chat-context-open-btn");
    await open.click();
    await expect(page.locator("[data-testid=viewer-title]:visible")).toHaveText("Rudder stock scantlings");
    await page.goBack();
    await expect(page.getByTestId("copilot-tab")).toBeVisible();
    await expect(page.getByTestId("context-pill")).toContainText("Rudder stock scantlings");
  });

  test("the context note survives a reload after the assistant answers; clearing it also survives", async ({ page }) => {
    const { chat } = await bootChat(page);
    await page.getByTestId("context-pill").click();
    await dialog(page, "Note context").getByRole("option", { name: /Stability booklet/ }).click();
    await ask(page, "What is left?");
    await waitStream(page);
    await answer(page, { text: "Two items." });
    await expect(page.getByTestId("assistant-bubble")).toContainText("Two items.");
    await expect.poll(() => lastPut(chat).threads[0].entries.length).toBe(2);
    expect(lastPut(chat).threads[0].contextNote).toBe(BOOKLET);

    await page.reload();
    await openCopilot(page);
    await expect(page.getByTestId("assistant-bubble")).toContainText("Two items.");
    await expect(page.getByTestId("context-pill")).toContainText("Context:");
    await expect(page.getByTestId("context-pill")).toContainText("Stability booklet");

    await page.getByRole("button", { name: "Clear note context" }).click();
    await expect(page.getByTestId("context-pill")).toContainText("No note context");
    await expect.poll(() => lastPut(chat).threads[0].contextNote).toBeNull();
    await page.reload();
    await openCopilot(page);
    await expect(page.getByTestId("assistant-bubble")).toContainText("Two items.");
    await expect(page.getByTestId("context-pill")).toContainText("No note context");
  });

  test("a thread saved without contextNote falls back to its linked note or its last question's context", async ({ page }) => {
    const chat = new ChatState();
    chat.threads = [{ id: "old", title: "Old", createdAt: 1, updatedAt: 2, entries: [userEntry("Hi", { context: `the note ${BOOKLET}` }), assistantEntry("Hello.")] }];
    chat.activeId = "old";
    await bootChat(page, chat);
    await expect(page.getByTestId("context-pill")).toContainText("Stability booklet");
  });

  test("the keyboard up: the composer stays above it, the nav gives way; and at 360px nothing overflows", async ({ page }) => {
    await bootChat(page);
    await composer(page).fill("A question with the keyboard open");
    await page.setViewportSize({ width: 390, height: 520 });
    await expect(nav(page)).toHaveCount(0);
    const box = (await page.getByTestId("composer").boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(520.5);
    await expect(sendButton(page)).toBeVisible();
    await shot(page, "m3-09-chat-keyboard");
    await page.setViewportSize({ width: 360, height: 740 });
    await expect(nav(page)).toBeVisible();
    const overflow = await page.getByTestId("copilot-tab").evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const input360 = (await composer(page).boundingBox())!;
    let prevRight = 0;
    for (const t of ["mode-button", "model-button", "effort-button"]) {
      const b = (await page.getByTestId(t).boundingBox())!;
      expect(b.x, t).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, t).toBeLessThanOrEqual(360 + 0.5);
      expect(b.y, t).toBeGreaterThanOrEqual(input360.y + input360.height);
      expect(b.x, t).toBeGreaterThanOrEqual(prevRight - 0.5);
      prevRight = b.x + b.width;
    }
    await expect(page.getByTestId("effort-button")).toContainText("Effort: Auto");
    await shot(page, "m3-10-chat-360");
  });
});
