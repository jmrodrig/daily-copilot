import { test, expect, type Page } from '@playwright/test';

const TREE = {
  space_id: 1,
  templates: [],
  content: {
    name: '', path: '', is_project: false, is_reference: false, project_id: null, notes: [],
    folders: [
      { name: 'Inbox', path: 'Inbox', is_project: false, is_reference: false, project_id: null, notes: [], folders: [] },
      { name: 'C7801', path: 'C7801', is_project: true, is_reference: false, project_id: 1, notes: [], folders: [
        { name: 'Notes-in', path: 'C7801/Notes-in', is_project: false, is_reference: false, project_id: null, notes: [], folders: [] },
        { name: 'Minutes', path: 'C7801/Minutes', is_project: false, is_reference: false, project_id: null, notes: [], folders: [] },
      ] },
    ],
  },
};

/** Space Preferences over a mocked backend; returns the PUT /api/spaces/1 bodies. */
async function setup(page: Page, space: Record<string, unknown> = {}) {
  const puts: Record<string, any>[] = [];
  const current = { id: 1, name: 'Naval Architecture', status_flow: null, custom_fields_schema: [], status_colors: {}, rag_folders: [], mcp_settings: {}, ...space };
  await page.route('**/api/**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/tree?*', (route) => route.fulfill({ json: TREE }));
  await page.route('**/api/spaces/1', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      puts.push(body);
      Object.assign(current, body);
    }
    return route.fulfill({ json: current });
  });
  await page.route('**/api/spaces', (route) => route.fulfill({ json: [current] }));
  await page.route('**/api/projects*', (route) => route.fulfill({ json: [] }));
  await page.goto('http://localhost:5173/space-preferences');
  return puts;
}

test('Default Note Folders sits right after General and saves the chosen folders', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const puts = await setup(page);

  const section = page.getByRole('region', { name: 'Default note folders' });
  await expect(section.getByRole('heading', { name: 'Default Note Folders' })).toBeVisible();

  // Directly after General, before the status flow.
  const order = await page.locator('section[aria-label]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  expect(order.slice(0, 3)).toEqual(['General', 'Default note folders', 'Status flow']);

  const quick = section.getByLabel('Quick notes folder', { exact: true });
  const meeting = section.getByLabel('Meeting minutes folder', { exact: true });
  await expect(quick).toHaveValue('Inbox');
  await expect(meeting).toHaveValue('Meetings');
  // Built-in default, every folder of the tree (nested ones too), top level and custom.
  await expect(quick.locator('option')).toContainText(['Top level (content/)', 'Inbox (default)', 'C7801', 'C7801/Notes-in', 'C7801/Minutes', 'Custom folder…']);
  // "Meetings" doesn't exist yet: the notice says it will be made.
  await expect(section).toContainText('Will be created automatically on first note.');
  await expect(section.getByRole('button', { name: 'Reset' })).toHaveCount(0);
  await expect(section.getByRole('button', { name: 'Save' })).toBeDisabled();

  await quick.selectOption('C7801/Notes-in');
  await expect(section.getByRole('button', { name: 'Reset' })).toHaveCount(1);
  await meeting.selectOption('Custom folder…');
  const custom = section.getByLabel('Meeting minutes folder custom path');
  await custom.fill('C7801/Weekly sync');
  await expect(section).toContainText('Will be created automatically on first note.');
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.screenshot({ path: 'screenshots/space-preferences-default-folders.png' });

  await section.getByRole('button', { name: 'Save' }).click();
  await expect(section.getByText('Saved.')).toBeVisible();
  expect(puts.at(-1)).toEqual({ default_folders: { quick_notes: 'C7801/Notes-in', meeting_notes: 'C7801/Weekly sync' } });

  // Reset puts the built-in default back; saving sends it.
  await section.getByRole('button', { name: 'Reset' }).first().click();
  await expect(quick).toHaveValue('Inbox');
  await section.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => puts.at(-1)).toEqual({ default_folders: { quick_notes: 'Inbox', meeting_notes: 'C7801/Weekly sync' } });
  expect(errors).toEqual([]);
});

test('a space’s saved folders are shown, and the top level can be chosen', async ({ page }) => {
  const puts = await setup(page, { default_folders: { quick_notes: 'C7801/Minutes', meeting_notes: '' } });
  const section = page.getByRole('region', { name: 'Default note folders' });
  await expect(section.getByLabel('Quick notes folder', { exact: true })).toHaveValue('C7801/Minutes');
  await expect(section.getByLabel('Meeting minutes folder', { exact: true })).toHaveValue('__top__');
  await section.getByLabel('Quick notes folder', { exact: true }).selectOption('__top__');
  await section.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => puts.at(-1)).toEqual({ default_folders: { quick_notes: '', meeting_notes: '' } });
});
