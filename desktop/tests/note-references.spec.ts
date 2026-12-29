import { test, expect, type Page } from '@playwright/test';

const TASK = {
  id: 7, space_id: 1, project_id: 1, project_code: 'C7801', title: 'Order the steel', description: 'Grade S355', status: 'todo',
  priority: 'normal', assignee: 'Ana', start_date: '2026-10-01', deadline: '2026-10-20', completion_percent: 0, is_gantt_task: false,
  is_milestone: false, tags: [], note_path: 'C7801/Rudder.md', comments: [] as Record<string, unknown>[], custom_fields: {},
};
const THREADS = [
  { id: 't1', title: 'Rudder scantlings vs class rules', createdAt: 1, updatedAt: Date.now() - 3 * 3_600_000, entries: [{}, {}, {}, {}], linkedNotes: ['C7801/Rudder.md'] },
];
const OTHER_THREAD = { id: 't2', title: 'Keel draft question', createdAt: 1, updatedAt: Date.now() - 86_400_000 * 3, entries: [{}, {}], linkedNotes: [] as string[] };
const REFS = [
  { path: 'C7801/Hull loads.md', title: 'Hull loads', state: 'published', direction: 'both' },
  { path: 'C7801/Weekly sync.md', title: 'Weekly sync', state: 'published', direction: 'incoming' },
];

/** Mock one note (draft or published) with a linked task, linked notes and conversations; returns what was requested. */
async function setup(page: Page, state: 'draft' | 'published', opts: { empty?: boolean } = {}) {
  const note = { path: 'C7801/Rudder.md', frontmatter: { title: 'Rudder', state, tags: ['C7801'] }, content: 'Hello\n' };
  const threads = opts.empty ? [] : [...THREADS];
  const refCalls: string[] = [];
  await page.route('**/api/tasks?*', (route) => route.fulfill({ json: opts.empty ? [] : [TASK] }));
  await page.route('**/api/tasks/7', (route) => route.fulfill({ json: TASK }));
  await page.route('**/api/projects*', (route) => route.fulfill({ json: [{ id: 1, code: 'C7801', name: 'Bridge', folder_path: 'C7801' }] }));
  await page.route('**/api/spaces/1/tags', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/spaces', (route) => route.fulfill({ json: [{ id: 1, name: 'Default', status_flow: null, custom_fields_schema: [] }] }));
  await page.route('**/api/people?*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/notes?*', (route) => route.fulfill({ json: [] }));
  await page.route((url) => url.pathname === '/api/notes/file', (route) => route.fulfill({ json: note }));
  await page.route((url) => url.pathname === '/api/notes/references', (route) => {
    refCalls.push(route.request().url());
    return route.fulfill({ json: { path: note.path, linked_notes: opts.empty ? [] : REFS } });
  });
  await page.route((url) => url.pathname.startsWith('/api/chat/history'), async (route) => {
    const req = route.request();
    if (req.method() === 'PATCH') return route.fulfill({ json: {} });
    const q = new URL(req.url()).searchParams;
    if (q.get('note_path')) return route.fulfill({ json: { space_id: 1, threads, active_id: null } });
    return route.fulfill({ json: { space_id: 1, threads: [...threads, OTHER_THREAD], active_id: null } });
  });
  await page.goto('http://localhost:5173/note?space=1&path=C7801/Rudder.md');
  return { refCalls };
}

for (const state of ['published', 'draft'] as const) {
  test(`${state} note: References is collapsed and subtle, summarises, and expands to tasks, notes and conversations`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    const { refCalls } = await setup(page, state);
    const suffix = state === 'draft' ? '-draft' : '';

    const toggle = page.getByRole('button', { name: /^References/ });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toContainText('1 task · 2 notes · 1 chat');
    expect((await toggle.boundingBox())!.height).toBeLessThanOrEqual(32);
    // The old banners are gone.
    await expect(page.getByRole('region', { name: 'Linked tasks' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Linked conversations' })).toHaveCount(0);
    await expect(page.getByText('No linked conversations')).toHaveCount(0);
    await expect(page.getByText('Order the steel')).toHaveCount(0);
    await page.screenshot({ path: `screenshots/note-references-collapsed${suffix}.png` });

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const refs = page.getByRole('region', { name: 'References' });
    await expect(refs).toContainText('TASKS');
    await expect(refs).toContainText('NOTES');
    await expect(refs).toContainText('CONVERSATIONS');
    await expect(refs.getByRole('button', { name: 'Order the steel' })).toBeVisible();
    await expect(refs).toContainText('mutual');
    await expect(refs).toContainText('mentions this');
    await expect(refs.getByRole('link', { name: /Hull loads/ })).toHaveAttribute('href', /Hull/);
    await expect(refs).toContainText('4 messages');
    await page.screenshot({ path: `screenshots/note-references-expanded${suffix}.png` });

    // A task opens the task panel.
    await refs.getByRole('button', { name: 'Order the steel' }).click();
    await expect(page).toHaveURL(/taskId=7/);
    await expect(page.getByRole('region', { name: 'Task details' }).getByLabel('Title')).toHaveValue('Order the steel');

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(refCalls.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
}

test('conversations: + Link popover, New chat, and unlink ×', async ({ page }) => {
  await setup(page, 'published');
  await page.getByRole('button', { name: /^References/ }).click();
  const refs = page.getByRole('region', { name: 'References' });

  await refs.getByRole('button', { name: '+ Link' }).click();
  const popover = page.getByRole('dialog', { name: 'Link a conversation' });
  await expect(popover).toContainText('Keel draft question');
  await expect(popover).not.toContainText('Rudder scantlings vs class rules');
  await expect(popover.getByRole('button', { name: '+ Start new linked chat' })).toBeVisible();
  await page.screenshot({ path: 'screenshots/note-references-link-popover.png' });
  // A mousedown outside closes the popover.
  await page.getByRole('heading', { level: 1 }).click();
  await expect(popover).toHaveCount(0);

  await expect(refs.getByRole('button', { name: 'New chat' })).toBeVisible();

  await refs.getByRole('button', { name: /Unlink/ }).click();
  await expect(refs.getByRole('button', { name: 'Rudder scantlings vs class rules' })).toHaveCount(0);
});

test('a note with nothing linked shows a quiet References row, with None in each section', async ({ page }) => {
  await setup(page, 'published', { empty: true });
  const toggle = page.getByRole('button', { name: /^References/ });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveText('References');
  await page.screenshot({ path: 'screenshots/note-references-empty-collapsed.png' });
  await toggle.click();
  await expect(page.getByRole('region', { name: 'References' }).getByText('None', { exact: true })).toHaveCount(3);
  await page.screenshot({ path: 'screenshots/note-references-empty.png' });
});

test('References collapses again when another note is opened', async ({ page }) => {
  await setup(page, 'published');
  const toggle = page.getByRole('button', { name: /^References/ });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('link', { name: /Hull loads/ }).click();
  await expect(page).toHaveURL(/Hull/);
  await expect(page.getByRole('button', { name: /^References/ })).toHaveAttribute('aria-expanded', 'false');
});
