import { expect, test } from "@playwright/test";

import { bootChat } from "./chatRoutes";
import { assertCompactDensity, density } from "./density";
import { cardNotes, Mock } from "./fixtures";
import { bootNotes, bootTasks, dialog, nav } from "./helpers";

const notesMock = () => {
  const mock = new Mock();
  Object.assign(mock.notes, cardNotes());
  return mock;
};

test.describe("mobile density audit (shared/design-tokens.json density.mobile)", () => {
  test("budgets are read from the shared tokens", () => {
    expect(density.button.defaultMaxHeightPx).toBe(40);
    expect(density.card.maxPaddingPx).toBe(12);
  });

  test("Notes: Cards, Tree, Recent", async ({ page }) => {
    await bootNotes(page, notesMock());
    await page.getByRole("tab", { name: "Cards" }).click();
    await expect(page.getByTestId("note-card").first()).toBeVisible();
    await assertCompactDensity(page, "Notes Cards");
    await page.getByRole("tab", { name: "Tree" }).click();
    await expect(page.getByRole("tree")).toBeVisible();
    await assertCompactDensity(page, "Notes Tree");
    await page.getByRole("tab", { name: "Recent" }).click();
    await expect(page.locator("[data-card]").first()).toBeVisible();
    await assertCompactDensity(page, "Notes Recent");
  });

  test("Note viewer and draft editor", async ({ page }) => {
    await bootNotes(page, notesMock());
    await page.getByRole("tab", { name: "Cards" }).click();
    await page.getByTestId("note-card").filter({ hasText: "Card text only" }).click();
    await expect(page.getByTestId("note-viewer")).toBeVisible();
    await assertCompactDensity(page, "Note Viewer");
    await page.goBack();
    await page.getByTestId("note-card").filter({ hasText: "Card checklist" }).click();
    await expect(page.getByTestId("note-editor")).toBeVisible();
    await assertCompactDensity(page, "Note Draft Editor");
  });

  test("Meeting setup and New note sheets", async ({ page }) => {
    await bootNotes(page, notesMock());
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByRole("menuitem", { name: "Meeting minutes" }).click();
    await expect(dialog(page, "Meeting minutes")).toBeVisible();
    await page.waitForTimeout(320);
    await assertCompactDensity(page, "Meeting Setup Sheet");
    await page.goBack();
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByRole("menuitem", { name: "New note" }).click();
    await expect(page.getByRole("dialog").first()).toBeVisible();
    await page.waitForTimeout(320);
    await assertCompactDensity(page, "New Note Sheet");
  });

  test("Tasks list", async ({ page }) => {
    await bootTasks(page, notesMock());
    await assertCompactDensity(page, "Tasks List");
  });

  test("Co-Pilot tab", async ({ page }) => {
    await bootChat(page, undefined, notesMock());
    await expect(nav(page).getByRole("button", { name: "Co-Pilot" })).toHaveAttribute("aria-current", "page");
    await assertCompactDensity(page, "Co-Pilot Tab");
  });
});
