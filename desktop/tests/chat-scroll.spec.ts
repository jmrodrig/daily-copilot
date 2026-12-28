import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Locator, type Page } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOTS_DIR = path.resolve(__dirname, '../screenshots');

test.use({
  colorScheme: 'dark',
  viewport: { width: 1440, height: 900 },
});

const NOTE = 'R5301/Weight and trim.md';

const REPLY = [
  'I checked the weight schedule against the latest **R5301** lightship estimate and drafted the update to the note.',
  '| Item | Weight (kg) | LCG (m) | VCG (m) |\n| --- | ---: | ---: | ---: |\n' +
    Array.from({ length: 14 }, (_, i) => `| Group ${i + 1} | ${1200 + i * 85} | ${(6.1 + i * 0.12).toFixed(2)} | ${(0.8 + i * 0.05).toFixed(2)} |`).join('\n'),
  'The keel and rig dominate the trim moment. Review the proposed edit below before approving it.',
].join('\n\n');

const noteLines = (revised: boolean) =>
  Array.from({ length: 60 }, (_, i) => `- Item ${i + 1}: ${1000 + i * 12 + (revised ? 25 : 0)} kg at frame ${i + 3}`).join('\n');

const PROPOSED_EDIT = {
  path: NOTE,
  content: `# Weight and trim\n\n${noteLines(true)}\n`,
  frontmatter: { title: 'Weight and trim' },
  previous_content: `# Weight and trim\n\n${noteLines(false)}\n`,
  previous_frontmatter: { title: 'Weight and trim' },
  base_hash: 'abc123',
};

/** Past turns, long enough to scroll. */
const longThread = {
  id: 'thread-long',
  title: 'Weight and trim review',
  createdAt: 1_760_000_000_000,
  updatedAt: 1_760_000_000_000,
  entries: Array.from({ length: 12 }, (_, i) => [
    { role: 'user', content: `Question ${i + 1}: how does group ${i + 1} affect the trim?`, prompt: null, context: null, attachments: [] },
    {
      role: 'assistant',
      content: `Answer ${i + 1}. ${'Moving the weight aft increases the trim by the stern, so check the moment first. '.repeat(4)}`,
      edits: [],
      written: [],
      toolCalls: [],
    },
  ]).flat(),
};

async function openApp(page: Page, threads: unknown[] = []) {
  const json = (glob: string, body: unknown) => page.route(glob, (route) => route.fulfill({ json: body }));
  await json('**/api/**', []); // anything not mocked below; later routes win
  await json('**/api/spaces*', [
    { id: 1, name: 'Naval Architecture', status_flow: null, custom_fields_schema: [], status_colors: {}, rag_folders: [] },
  ]);
  await json('**/api/tree*', {
    space_id: 1,
    content: { name: 'content', path: '', is_project: false, is_reference: false, project_id: null, folders: [], notes: [] },
    templates: [],
  });
  await json('**/api/models*', ['claude-opus-5-5']);
  await json('**/health', { chat_model: 'claude-opus-5-5' });
  await json('**/api/voice/recording/status*', { is_recording: false, is_paused: false, is_processing: false });
  await page.route('**/api/chat/history*', (route) =>
    route.fulfill({
      json:
        route.request().method() === 'GET'
          ? { space_id: 1, threads, active_id: threads.length ? longThread.id : null }
          : route.request().postDataJSON(),
    }),
  );
  await page.route('**/api/chat/stream', (route) => {
    const events = [
      { type: 'thought', subject: 'Reviewing the weight schedule', text: 'Comparing the groups.' },
      { type: 'tool_start', id: 't1', name: 'read_note', arguments: { path: NOTE } },
      { type: 'tool_end', id: 't1', name: 'read_note', ok: true },
      {
        type: 'done',
        response: {
          reply: REPLY,
          proposed_edits: [PROPOSED_EDIT],
          written_paths: [],
          tool_calls: [{ name: 'read_note', arguments: { path: NOTE }, ok: true }],
        },
      },
    ];
    return route.fulfill({ contentType: 'application/x-ndjson', body: events.map((e) => JSON.stringify(e)).join('\n') + '\n' });
  });
  await page.addInitScript(() => {
    localStorage.setItem('copilot.paneWidths', JSON.stringify({ left: 250, task: 400, chat: 540 }));
  });
  await page.goto('http://localhost:5173/');
  const messages = page.getByTestId('chat-messages-scroll');
  await expect(messages).toBeVisible();
  if (threads.length) await expect(page.getByText('Answer 12.')).toBeVisible();
  return messages;
}

const scrollTop = (messages: Locator) => messages.evaluate((el) => el.scrollTop);
const distanceToEnd = (messages: Locator) => messages.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
const expectAtEnd = (messages: Locator) => expect.poll(() => distanceToEnd(messages)).toBeLessThanOrEqual(2);

/** The scroll position once it has stopped moving (wheel and key scrolling are animated). */
async function settledTop(messages: Locator): Promise<number> {
  return messages.evaluate(
    (el) =>
      new Promise<number>((resolve) => {
        let last = el.scrollTop;
        let still = 0;
        const check = () => {
          still = el.scrollTop === last ? still + 1 : 0;
          last = el.scrollTop;
          if (still >= 15) resolve(last);
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
  );
}

/** Turns the wheel over the messages; returns where they settle. */
async function wheel(page: Page, messages: Locator, deltaY: number): Promise<number> {
  const box = (await messages.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 40);
  const before = await scrollTop(messages);
  await page.mouse.wheel(0, deltaY);
  await expect.poll(() => scrollTop(messages)).not.toBe(before);
  return settledTop(messages);
}

async function ask(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Ask a question' }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

test('the messages scroll in a plain block, bounded by the viewport', async ({ page }) => {
  const messages = await openApp(page, [longThread]);
  const style = await messages.evaluate((el) => {
    const { display, overflowY, overflowAnchor, overscrollBehaviorY } = getComputedStyle(el);
    return { display, overflowY, overflowAnchor, overscrollBehaviorY };
  });
  expect(style).toEqual({ display: 'block', overflowY: 'auto', overflowAnchor: 'none', overscrollBehaviorY: 'contain' });

  const box = (await messages.boundingBox())!;
  const composer = (await page.getByTestId('chat-composer').boundingBox())!;
  expect(box.height).toBeGreaterThan(200);
  expect(box.y + box.height).toBeLessThanOrEqual(composer.y + 1);
  expect(composer.y + composer.height).toBeLessThanOrEqual(900);
  // A conversation opens at its end.
  await expectAtEnd(messages);
});

test('a streamed turn with a large diff settles at the end, Approve and Reject in view', async ({ page }) => {
  const messages = await openApp(page, [longThread]);
  await ask(page, 'Update the weight and trim note');

  const approve = messages.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeVisible({ timeout: 10_000 });
  await settledTop(messages);
  await expectAtEnd(messages);
  await expect(approve).toBeInViewport({ ratio: 1 });
  await expect(messages.getByRole('button', { name: 'Reject', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('chat-scroll-to-bottom')).toHaveCount(0);

  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'chat-scroll-bottom-editcard.png') });
});

test('scrolling up while a reply is written is not fought, and the turn ending does not move it', async ({ page }) => {
  const messages = await openApp(page, [longThread]);
  await ask(page, 'Update the weight and trim note');
  await expect(messages.getByText('Writing response')).toBeVisible();

  const up = await wheel(page, messages, -500);
  expect(await distanceToEnd(messages)).toBeGreaterThan(300);
  await expect(messages.getByRole('button', { name: 'Approve', exact: true })).toBeAttached({ timeout: 10_000 });
  expect(Math.abs((await settledTop(messages)) - up)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('chat-scroll-to-bottom')).toBeVisible();
});

test('scrolled up, it stays there and offers a jump back to the end', async ({ page }) => {
  const messages = await openApp(page, [longThread]);
  await ask(page, 'Update the weight and trim note');
  await expect(messages.getByRole('button', { name: 'Approve', exact: true })).toBeVisible({ timeout: 10_000 });
  await settledTop(messages);
  const jump = page.getByTestId('chat-scroll-to-bottom');
  await expect(jump).toHaveCount(0);

  const up = await wheel(page, messages, -700);
  await expect(jump).toBeVisible();
  await page.waitForTimeout(500);
  expect(await scrollTop(messages)).toBe(up);
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'chat-scroll-jump-button.png') });

  await jump.click();
  await expect(jump).toHaveCount(0);
  await settledTop(messages);
  await expectAtEnd(messages);
  await expect(jump).toHaveCount(0);
});

test('the wheel goes on from where PageDown left off', async ({ page }) => {
  const messages = await openApp(page, [longThread]);
  await wheel(page, messages, -10_000);
  expect(await scrollTop(messages)).toBe(0);

  // Clicked first, so that the keys scroll the messages.
  await messages.click({ position: { x: 30, y: 4 } });
  await page.keyboard.press('PageDown');
  await expect.poll(() => scrollTop(messages)).toBeGreaterThan(100);
  const paged = await settledTop(messages);

  const up = await wheel(page, messages, -100);
  expect(up).toBeLessThan(paged);
  expect(paged - up).toBeLessThanOrEqual(150);
  const down = await wheel(page, messages, 100);
  expect(Math.abs(down - paged)).toBeLessThanOrEqual(50);
  const further = await wheel(page, messages, 100);
  expect(further).toBeGreaterThan(down);

  // And the wheel alone reaches the very end.
  await wheel(page, messages, 10_000);
  await expectAtEnd(messages);
});

test('a long question caps the input, leaving the messages in place', async ({ page }) => {
  const messages = await openApp(page, [longThread]);
  const input = page.getByRole('textbox', { name: 'Ask a question' });
  await input.fill(Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`).join('\n'));

  expect((await input.boundingBox())!.height).toBeLessThanOrEqual(164);
  expect(await input.evaluate((el) => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto')).toBe(true);
  expect((await messages.boundingBox())!.height).toBeGreaterThan(200);

  // Typing at the cap keeps the messages at their end...
  const jump = page.getByTestId('chat-scroll-to-bottom');
  await input.press('End');
  await input.pressSequentially(' and more');
  await settledTop(messages);
  await expectAtEnd(messages);
  await expect(jump).toHaveCount(0);

  // ...or wherever they were scrolled to.
  const up = await wheel(page, messages, -400);
  await input.pressSequentially(' text');
  expect(await settledTop(messages)).toBe(up);
  await expect(jump).toBeVisible();
});
