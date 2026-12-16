import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOTS_DIR = path.resolve(__dirname, '../screenshots');
const JP3_NOTE_PATH = 'PROCEDURES/JP3 bearing install.md';
const NON_CANONICAL_DRAFT = 'confirm the housing is in position and allined on centerline\n\n  \n\n\n\n&nbsp;';

test('NotePage automatically reloads when notifyNoteUpdated is fired and note is clean', async ({ page }) => {
  let noteContent = 'Initial content';
  await page.route((url) => url.pathname === '/api/tasks', (route) => route.fulfill({ json: [] }));
  await page.route((url) => url.pathname === '/api/notes/file', async (route) => {
    await route.fulfill({
      json: {
        path: 'Projects/Test.md',
        frontmatter: { title: 'Test Note', state: 'published' },
        content: noteContent,
      },
    });
  });

  await page.goto('http://localhost:5173/note?space=1&path=Projects/Test.md');
  await expect(page.locator('.note-body')).toContainText('Initial content');

  // Change content on disk/mock
  noteContent = 'Updated content from Co-pilot';

  // Dispatch note update event
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('copilot:note-updated', {
        detail: { spaceId: 1, path: 'Projects/Test.md' },
      })
    );
  });

  // Verify that NotePage automatically refreshed and displays the new content
  await expect(page.locator('.note-body')).toContainText('Updated content from Co-pilot');
});

test('NotePage shows conflict banner when external update happens while user has unsaved draft', async ({ page }) => {
  let noteContent = 'Initial draft content';
  await page.route((url) => url.pathname === '/api/tasks', (route) => route.fulfill({ json: [] }));
  await page.route((url) => url.pathname === '/api/notes/file', async (route) => {
    await route.fulfill({
      json: {
        path: 'Projects/Draft.md',
        frontmatter: { title: 'Draft Note', state: 'draft' },
        content: noteContent,
      },
    });
  });

  await page.goto('http://localhost:5173/note?space=1&path=Projects/Draft.md');
  await expect(page.locator('.ProseMirror')).toBeVisible();

  // Make the editor dirty by typing in it
  await page.locator('.ProseMirror').fill('User typing unsaved edits here');

  // External update arrives
  noteContent = 'Disk updated version';
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('copilot:note-updated', {
        detail: { spaceId: 1, path: 'Projects/Draft.md' },
      })
    );
  });

  // Should show the warning banner
  await expect(page.getByText('Co-pilot updated this note on disk.')).toBeVisible();
  const reloadBtn = page.getByRole('button', { name: 'Reload to view changes' });
  await expect(reloadBtn).toBeVisible();

  // Click reload
  await reloadBtn.click();
  await expect(page.getByText('Co-pilot updated this note on disk.')).not.toBeVisible();
  await expect(page.locator('.ProseMirror')).toContainText('Disk updated version');
});

test('CopilotChat displays progressive payout with Thinking, Answering, and Finished phases', async ({ page }) => {
  // Mock models and prompts
  await page.route((url) => url.pathname === '/api/models', (route) => route.fulfill({ json: ['gemini-2.5-pro'] }));
  await page.route((url) => url.pathname === '/api/prompts', (route) => route.fulfill({ json: [] }));
  await page.route((url) => url.pathname === '/health', (route) => route.fulfill({ json: { chat_model: 'gemini-2.5-pro' } }));
  await page.route((url) => url.pathname === '/api/tasks', (route) => route.fulfill({ json: [] }));
  await page.route((url) => url.pathname === '/api/notes/file', (route) => route.fulfill({ json: { path: 'test.md', frontmatter: {}, content: '' } }));

  // Mock /api/chat/stream to return a simulated response without text_delta (bulk response like Gemini API)
  await page.route((url) => url.pathname === '/api/chat/stream', async (route) => {
    const stream = [
      JSON.stringify({ type: 'thought', subject: 'Analyzing query', text: 'Considering relevant information...' }),
      JSON.stringify({
        type: 'done',
        response: {
          reply: 'Here is the comprehensive yacht design specification and naval architectural summary.',
          proposed_edits: [],
          written_paths: [],
          tool_calls: [],
        },
      }),
    ].join('\n') + '\n';

    await route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: stream,
    });
  });

  await page.goto('http://localhost:5173/note?space=1&path=test.md');

  // Locate chat input and send question
  const chatInput = page.locator('textarea[placeholder*="Ask"]').or(page.locator('section[aria-label="Ask the knowledge base"] textarea'));
  await expect(chatInput).toBeVisible();
  await chatInput.fill('Summarize naval specs');
  await chatInput.press('Enter');

  // Should see LiveActivityCard in answering phase or writing response badge
  await expect(page.getByText('Writing response')).toBeVisible({ timeout: 5000 });
  await expect(page.getByText('Answering…')).toBeVisible();

  // Should see finished answering indicator permanently in chat
  await expect(page.locator('span', { hasText: 'Finished answering' })).toBeVisible({ timeout: 6000 });
});

type NotePutPayload = { space_id: number; path: string; content?: string; title?: string; state?: string };
type ApplyEditPayload = {
  space_id: number;
  path: string;
  content: string;
  frontmatter: Record<string, unknown>;
  base_hash: string | null;
};

async function setupDraftNoteMocks(
  page: Page,
  options: {
    notePath?: string;
    title?: string;
    initialContent: string;
    initialHash?: string;
  },
) {
  const notePath = options.notePath ?? JP3_NOTE_PATH;
  const title = options.title ?? 'JP3 bearing install';
  let noteContent = options.initialContent;
  let currentHash = options.initialHash ?? 'hash-initial';
  const putRequests: NotePutPayload[] = [];
  const applyEditResponses: { status: number; body: ApplyEditPayload }[] = [];
  const chatRequests: Record<string, unknown>[] = [];
  const pageErrors: string[] = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.route('**/api/spaces*', (route) => {
    if (route.request().url().includes('/tags')) return route.fulfill({ json: [] });
    return route.fulfill({
      json: [{ id: 1, name: 'Naval Architecture', status_flow: null, custom_fields_schema: [], status_colors: {} }],
    });
  });
  await page.route('**/api/tree*', (route) =>
    route.fulfill({
      json: {
        space_id: 1,
        content: {
          name: '',
          path: '',
          is_project: false,
          is_reference: false,
          project_id: null,
          notes: [],
          folders: [
            {
              name: 'PROCEDURES',
              path: 'PROCEDURES',
              is_project: false,
              is_reference: false,
              project_id: null,
              folders: [],
              notes: [{ path: notePath, title }],
            },
          ],
        },
        templates: [],
      },
    }),
  );
  await page.route('**/api/tasks*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/projects*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/views*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/notes/recent*', (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/notes(\?|$)/, (route) =>
    route.fulfill({ json: [{ path: notePath, title }] }),
  );
  await page.route('**/api/models*', (route) => route.fulfill({ json: ['gemini-2.5-pro'] }));
  await page.route('**/api/prompts*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/people*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/triage*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/voice/recording/status*', (route) => route.fulfill({ json: { active: false } }));
  await page.route('**/api/chat/history*', (route) => {
    if (route.request().method() === 'PUT') {
      return route.fulfill({ json: route.request().postDataJSON() });
    }
    return route.fulfill({ json: { space_id: 1, threads: [], active_id: null } });
  });
  await page.route('**/health', (route) => route.fulfill({ json: { chat_model: 'gemini-2.5-pro' } }));

  await page.route('**/api/notes/file*', (route) => {
    if (route.request().method() === 'PUT') {
      const payload = route.request().postDataJSON() as NotePutPayload;
      putRequests.push(payload);
      if (typeof payload.content === 'string') {
        noteContent = payload.content;
      }
      currentHash = 'hash-autosaved';
      return route.fulfill({
        json: {
          path: notePath,
          frontmatter: { title: payload.title ?? title, state: payload.state ?? 'draft' },
          content: noteContent,
        },
      });
    }
    return route.fulfill({
      json: {
        path: notePath,
        frontmatter: { title, state: 'draft' },
        content: noteContent,
      },
    });
  });

  await page.route('**/api/notes/apply-edit*', (route) => {
    const req = route.request().postDataJSON() as ApplyEditPayload;
    if (req.base_hash !== currentHash) {
      applyEditResponses.push({ status: 409, body: req });
      return route.fulfill({
        status: 409,
        json: {
          detail: `${notePath} changed since the edit was proposed; ask the Co-pilot again`,
        },
      });
    }
    noteContent = req.content;
    currentHash = 'hash-applied';
    applyEditResponses.push({ status: 200, body: req });
    return route.fulfill({
      status: 200,
      json: { path: req.path, written: true },
    });
  });

  return {
    notePath,
    title,
    putRequests,
    applyEditResponses,
    chatRequests,
    pageErrors,
    getNoteContent: () => noteContent,
    setNoteContent: (next: string) => {
      noteContent = next;
    },
    getCurrentHash: () => currentHash,
  };
}

test('Draft note with non-canonical disk markdown does not trigger spurious auto-save on mount', async ({ page }) => {
  const ctx = await setupDraftNoteMocks(page, {
    initialContent: NON_CANONICAL_DRAFT,
  });

  await page.goto(`http://localhost:5173/note?space=1&path=${encodeURIComponent(ctx.notePath)}`);
  await expect(page.locator('.ProseMirror')).toContainText('confirm the housing is in position and allined on centerline');
  await expect(page.locator('[role="status"]').filter({ hasText: 'Saved' })).toBeVisible();

  // Wait beyond AUTO_SAVE_DELAY (2000ms) without touching the editor
  await page.waitForTimeout(2600);

  expect(ctx.putRequests).toHaveLength(0);
  await expect(page.locator('[role="status"]').filter({ hasText: 'Saved' })).toBeVisible();
  expect(ctx.pageErrors).toEqual([]);
});

test('Ask first proposed edit approves cleanly after idle wait without false 409 conflict', async ({ page }) => {
  const approvedContent =
    '## Alignment & Installation Checks\n\n' +
    '1. Confirm the bearing housing is seated cleanly in position and aligned on vessel centerline.\n' +
    '2. Verify rudder stock concentricity and radial clearance with a dial indicator prior to final torque.\n' +
    '3. Torque flange fasteners in a cross pattern and record final runout in the sea-trial log.';
  const replyText =
    'I prepared a clean procedure update for `PROCEDURES/JP3 bearing install.md` with alignment, concentricity, and torque check steps. Review the diff below and click **Approve** when ready.';

  const ctx = await setupDraftNoteMocks(page, {
    initialContent: NON_CANONICAL_DRAFT,
    initialHash: 'hash-initial',
  });

  await page.route('**/api/chat/stream*', async (route) => {
    const reqBody = route.request().postDataJSON() as Record<string, unknown>;
    ctx.chatRequests.push(reqBody);
    const stream =
      [
        JSON.stringify({
          type: 'tool_start',
          id: 'tool-1',
          name: 'write_note',
          arguments: { path: ctx.notePath },
        }),
        JSON.stringify({
          type: 'tool_end',
          id: 'tool-1',
          name: 'write_note',
          ok: true,
        }),
        JSON.stringify({ type: 'text_delta', delta: replyText }),
        JSON.stringify({
          type: 'done',
          response: {
            reply: replyText,
            proposed_edits: [
              {
                path: ctx.notePath,
                content: approvedContent,
                frontmatter: { title: ctx.title, state: 'draft' },
                previous_content: NON_CANONICAL_DRAFT,
                previous_frontmatter: { title: ctx.title, state: 'draft' },
                base_hash: 'hash-initial',
              },
            ],
            written_paths: [],
            tool_calls: [{ name: 'write_note', arguments: { path: ctx.notePath }, ok: true }],
          },
        }),
      ].join('\n') + '\n';

    await route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: stream,
    });
  });

  await page.goto(`http://localhost:5173/note?space=1&path=${encodeURIComponent(ctx.notePath)}`);
  await expect(page.locator('.ProseMirror')).toContainText('confirm the housing is in position and allined on centerline');

  // Ensure Ask first mode is active
  const askFirstBtn = page.getByRole('button', { name: 'Ask first', exact: true });
  await expect(askFirstBtn).toHaveAttribute('aria-pressed', 'true');

  // Send prompt to Co-pilot
  const chatInput = page.locator('section[aria-label="Ask the knowledge base"] textarea');
  await expect(chatInput).toBeVisible();
  await chatInput.fill('Update this note with the recommended alignment and torque check steps');
  await chatInput.press('Enter');

  // Wait for proposed edit card to appear
  const approveBtn = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approveBtn).toBeVisible({ timeout: 6000 });
  await expect(page.getByText('Waiting for approval')).toBeVisible();
  expect(ctx.chatRequests[0]?.access_mode).toBe('ask_first');

  // Step away for longer than AUTO_SAVE_DELAY (2000ms)
  await page.waitForTimeout(2600);
  expect(ctx.putRequests).toHaveLength(0);
  expect(ctx.getCurrentHash()).toBe('hash-initial');

  // Approve the proposed edit
  await approveBtn.click();

  // Verify HTTP 200, no conflict error, applied badge shown, and editor reloaded with approved content
  await expect(page.getByText('Written to note')).toBeVisible({ timeout: 6000 });
  await expect(page.getByText('Could not save')).not.toBeVisible();
  await expect(page.getByText(/changed since the edit was proposed/i)).not.toBeVisible();
  expect(ctx.applyEditResponses).toHaveLength(1);
  expect(ctx.applyEditResponses[0].status).toBe(200);
  await expect(page.locator('.ProseMirror')).toContainText('Confirm the bearing housing is seated cleanly in position');
  await expect(page.locator('.ProseMirror')).toContainText('Torque flange fasteners in a cross pattern');
  await expect(page.locator('[role="status"]').filter({ hasText: 'Saved' })).toBeVisible();

  // Capture verification screenshot
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, 'ask-first-approve-no-conflict.png'),
    fullPage: false,
  });

  expect(ctx.pageErrors).toEqual([]);
});

test('Ask first proposed edit does not show false conflict banner when user has unsaved edits', async ({ page }) => {
  const proposedContent = 'Updated housing alignment procedure from Co-pilot.';
  const replyText = 'Proposed an update to the bearing install procedure.';

  const ctx = await setupDraftNoteMocks(page, {
    initialContent: 'Initial draft content',
    initialHash: 'hash-initial',
  });

  await page.route('**/api/chat/stream*', async (route) => {
    ctx.chatRequests.push(route.request().postDataJSON() as Record<string, unknown>);
    const stream =
      [
        JSON.stringify({
          type: 'tool_start',
          id: 'tool-1',
          name: 'write_note',
          arguments: { path: ctx.notePath },
        }),
        JSON.stringify({
          type: 'tool_end',
          id: 'tool-1',
          name: 'write_note',
          ok: true,
        }),
        JSON.stringify({ type: 'text_delta', delta: replyText }),
        JSON.stringify({
          type: 'done',
          response: {
            reply: replyText,
            proposed_edits: [
              {
                path: ctx.notePath,
                content: proposedContent,
                frontmatter: { title: ctx.title, state: 'draft' },
                previous_content: 'Initial draft content',
                previous_frontmatter: { title: ctx.title, state: 'draft' },
                base_hash: 'hash-initial',
              },
            ],
            written_paths: [],
            tool_calls: [{ name: 'write_note', arguments: { path: ctx.notePath }, ok: true }],
          },
        }),
      ].join('\n') + '\n';

    await route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: stream,
    });
  });

  await page.goto(`http://localhost:5173/note?space=1&path=${encodeURIComponent(ctx.notePath)}`);
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeVisible();

  const askFirstBtn = page.getByRole('button', { name: 'Ask first', exact: true });
  await expect(askFirstBtn).toHaveAttribute('aria-pressed', 'true');

  // Type unsaved edits so NotePage is dirty
  await editor.fill('User typing unsaved local edits in draft');
  await expect(page.locator('[role="status"]').filter({ hasText: 'Unsaved changes' })).toBeVisible();

  // Trigger Co-pilot proposed edit while the note has unsaved changes
  const chatInput = page.locator('section[aria-label="Ask the knowledge base"] textarea');
  await chatInput.fill('Propose improvements to this note');
  await chatInput.press('Enter');

  // Proposal card appears, and NO external-change conflict banner appears
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeVisible({ timeout: 6000 });
  await expect(page.getByText('Co-pilot updated this note on disk.')).not.toBeVisible();
  expect(ctx.pageErrors).toEqual([]);
});

test('Write directly mode still live-reloads a clean open draft note automatically', async ({ page }) => {
  const updatedContent = 'Direct Co-pilot update written straight to disk.';
  const replyText = 'I updated `PROCEDURES/JP3 bearing install.md` directly.';

  const ctx = await setupDraftNoteMocks(page, {
    initialContent: NON_CANONICAL_DRAFT,
    initialHash: 'hash-initial',
  });

  await page.route('**/api/chat/stream*', async (route) => {
    ctx.chatRequests.push(route.request().postDataJSON() as Record<string, unknown>);
    ctx.setNoteContent(updatedContent);
    const stream =
      [
        JSON.stringify({
          type: 'tool_start',
          id: 'tool-1',
          name: 'write_note',
          arguments: { path: ctx.notePath },
        }),
        JSON.stringify({
          type: 'tool_end',
          id: 'tool-1',
          name: 'write_note',
          ok: true,
        }),
        JSON.stringify({ type: 'text_delta', delta: replyText }),
        JSON.stringify({
          type: 'done',
          response: {
            reply: replyText,
            proposed_edits: [],
            written_paths: [ctx.notePath],
            tool_calls: [{ name: 'write_note', arguments: { path: ctx.notePath }, ok: true }],
          },
        }),
      ].join('\n') + '\n';

    await route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: stream,
    });
  });

  await page.goto(`http://localhost:5173/note?space=1&path=${encodeURIComponent(ctx.notePath)}`);
  await expect(page.locator('.ProseMirror')).toContainText('confirm the housing is in position and allined on centerline');

  // Switch to Write directly mode
  const writeDirectlyBtn = page.getByRole('button', { name: 'Write directly', exact: true });
  await writeDirectlyBtn.click();
  await expect(writeDirectlyBtn).toHaveAttribute('aria-pressed', 'true');

  // Send prompt
  const chatInput = page.locator('section[aria-label="Ask the knowledge base"] textarea');
  await chatInput.fill('Update the bearing install procedure directly');
  await chatInput.press('Enter');

  // Editor should live-reload cleanly with the updated disk content and show no conflict banner
  await expect(page.locator('.ProseMirror')).toContainText(updatedContent, { timeout: 6000 });
  await expect(page.getByText('Co-pilot updated this note on disk.')).not.toBeVisible();
  expect(ctx.chatRequests[0]?.access_mode).toBe('write_directly');
  expect(ctx.putRequests).toHaveLength(0);
  expect(ctx.pageErrors).toEqual([]);
});
