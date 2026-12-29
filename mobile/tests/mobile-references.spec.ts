import { expect, test } from "@playwright/test";

import { Mock } from "./fixtures";
import { bootNotes, calls, dialog, shot } from "./helpers";

const RUDDER = "C7801/Design/Rudder stock scantlings.md";

async function openRudder(page: import("@playwright/test").Page, mock = new Mock()) {
  const out = await bootNotes(page, mock);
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
    expect((await refs.getByRole("button", { name: "New", exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await shot(page, "m2f3-references-expanded");

    // A linked task opens its sheet.
    await refs.getByRole("button", { name: /Order the steel/ }).click();
    await expect(dialog(page, "Task 12")).toBeVisible();
    await page.goBack();
    await expect(dialog(page, "Task 12")).toHaveCount(0);

    // A conversation says chat arrives later; no navigation.
    await refs.getByRole("button", { name: /Check rudder scantlings/ }).click();
    await expect(page.getByText("arrives in Milestone 3")).toBeVisible();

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
