import { expect, type Page } from "@playwright/test";

import { Mock, mockApi } from "./fixtures";

/** Sheets and popovers slide in over ~180ms: shoot them at rest. */
export const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(320);
  await page.screenshot({ path: `screenshots/${name}.png` });
};

/** A board shot: the pager and the tab strip scroll smoothly, so wait until both have stopped. */
export const shotBoard = async (page: Page, name: string) => {
  await page.waitForFunction(
    () =>
      new Promise<boolean>((resolve) => {
        const el = document.querySelector('[data-testid="board-pager"]');
        const a = el?.scrollLeft;
        setTimeout(() => resolve(el?.scrollLeft === a), 250);
      }),
  );
  await shot(page, name);
};

export const nav = (page: Page) => page.getByRole("navigation", { name: "Primary" });

/** Boots the app on the Notes tab. */
export async function bootNotes(page: Page, mock = new Mock()) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mockApi(page, mock);
  await page.goto("/m/");
  await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
  return { mock, errors };
}

/** Boots the app and opens the Tasks tab (list mode, the first list view). */
export async function bootTasks(page: Page, mock = new Mock(), opts: { mode?: "list" | "board"; view?: string } = {}) {
  if (opts.mode) await page.addInitScript(([m]) => localStorage.setItem("copilot.mobile.tasks.mode.1", m), [opts.mode]);
  const out = await bootNotes(page, mock);
  await nav(page).getByRole("button", { name: "Tasks" }).click();
  await expect(page.getByTestId("tasks-tab")).toBeVisible();
  if (opts.mode === "board") await expect(page.getByTestId("kanban")).toBeVisible();
  else await expect(page.getByTestId("task-row").first()).toBeVisible();
  return out;
}

export const rows = (page: Page) => page.getByTestId("task-row");
export const row = (page: Page, title: string | RegExp) => rows(page).filter({ hasText: title }).first();
export const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });

/** The requests the companion made whose URL matches. */
export const calls = (mock: Mock, method: string, re: RegExp) => mock.requests.filter((r) => r.method === method && re.test(r.url));
