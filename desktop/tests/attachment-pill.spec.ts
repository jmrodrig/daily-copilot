import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOTS_DIR = path.resolve(__dirname, '../screenshots');
const PDF_URL = '/api/notes/image/1/report.pdf';
const PDF_URL_2 = '/api/notes/image/1/jp3.pdf';

/** A valid minimal 1-page %PDF-1.4 document so pdf.js renders cleanly in both MediaLightbox and PdfWidget. */
function minimalPdf(heading = 'C7801 Stability Report'): Buffer {
  const stream = [
    'BT',
    '/F1 24 Tf 72 700 Td',
    `(${heading}) Tj`,
    '/F1 13 Tf 0 -32 Td',
    '(Hydrostatic freeboard & intact stability check - Page 1 of 1) Tj',
    'ET',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** Mock shared app & PDF asset APIs so NotePage, MediaLightbox, and PdfWidget load cleanly without errors. */
async function mockSharedApis(page: Page) {
  const pdfBuffer = minimalPdf();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.route('**/api/spaces*', (route) =>
    route.fulfill({
      json: [{ id: 1, name: 'Naval Architecture', status_flow: null, custom_fields_schema: [], status_colors: {} }],
    }),
  );
  await page.route('**/api/tree*', (route) =>
    route.fulfill({
      json: [
        {
          name: 'C7801',
          path: 'C7801',
          is_project: true,
          color: '#6CB6EA',
          children: [{ name: 'test.md', path: 'C7801/test.md', title: 'Stability Report Review', state: 'draft' }],
        },
      ],
    }),
  );
  await page.route('**/api/tasks*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/projects*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/views*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/notes/recent*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/chat/history*', (route) => route.fulfill({ json: { space_id: 1, threads: [], active_id: null } }));
  await page.route('**/health', (route) => route.fulfill({ json: { chat_model: 'gemini-2.5-pro' } }));

  await page.route('**/api/notes/image/1/*.pdf.markup.json*', (route) =>
    route.fulfill({ json: { strokes: [], comments: [] } }),
  );
  await page.route('**/api/notes/image/1/*.pdf/markup*', (route) =>
    route.fulfill({ json: { strokes: [], comments: [] } }),
  );
  await page.route('**/api/notes/image/1/*.pdf', (route) =>
    route.fulfill({ contentType: 'application/pdf', body: pdfBuffer }),
  );
}

test('draft mode PDF attachment pill shows bubble menu (Open, Embed, Remove) without immediately opening', async ({ page }) => {
  await mockSharedApis(page);

  await page.route('**/api/notes/file*', (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      return route.fulfill({ json: { path: 'C7801/test.md', frontmatter: { state: 'draft', title: 'Stability Report Review' }, content: body.content } });
    }
    return route.fulfill({
      json: { path: 'C7801/test.md', frontmatter: { state: 'draft', title: 'Stability Report Review' }, content: 'Before ' },
    });
  });

  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/notes/image', async (route) => {
    await released;
    await route.fulfill({ json: { url: PDF_URL } });
  });

  await page.goto('http://localhost:5173/note?space=1&path=C7801/test.md');
  const editor = page.locator('.note-body');
  await editor.click();
  await page.keyboard.press('End');

  await page.getByRole('toolbar', { name: 'Formatting' }).locator('input[type="file"]').setInputFiles({
    name: 'report.pdf',
    mimeType: 'application/pdf',
    buffer: minimalPdf(),
  });

  // Uploading: a placeholder pill with a progress bar.
  const placeholder = page.locator('.upload-pill');
  await expect(placeholder).toBeVisible();
  await expect(placeholder).toContainText('report.pdf');
  await expect(placeholder.locator('.upload-pill-bar')).toHaveCount(1);

  release();

  // Uploaded: the placeholder gives way to the attachment pill, which asks for the pointer.
  const pill = editor.locator(`a[href="${PDF_URL}"]:not([download])`);
  await expect(pill).toBeVisible();
  await expect(placeholder).toHaveCount(0);
  expect(await pill.evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer');
  expect(await pill.evaluate((el) => getComputedStyle(el, '::before').cursor)).toBe('pointer');

  const dialog = page.getByRole('dialog', { name: 'report.pdf' });
  const menu = page.getByRole('toolbar', { name: 'Link actions' });
  const openLink = menu.getByRole('link', { name: 'Open' });
  const embedButton = menu.getByRole('button', { name: 'Embed PDF' });
  const removeButton = menu.getByRole('button', { name: 'Remove attachment' });

  // Clicking the left edge / paperclip icon area of the pill shows the bubble menu without immediately opening the PDF.
  await pill.click({ position: { x: 6, y: 8 } });
  await expect(dialog).toHaveCount(0);
  await expect(menu).toBeVisible();
  await expect(openLink).toBeVisible();
  await expect(embedButton).toBeVisible();
  await expect(removeButton).toBeVisible();

  // Verify bubble menu sits cleanly below the pill.
  const pillBox = (await pill.boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.y).toBeGreaterThanOrEqual(pillBox.y + pillBox.height);

  // Capture visual QA screenshot of the draft pill + bubble menu.
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'pdf-pill-bubble-menu-draft.png') });

  // Click Open in the bubble menu -> MediaLightbox opens; closing and re-clicking the pill re-shows the bubble menu.
  await openLink.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('canvas[data-page="1"]')).toBeVisible();

  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);

  await pill.click();
  await expect(dialog).toHaveCount(0);
  await expect(menu).toBeVisible();
  await expect(openLink).toBeVisible();
  await expect(embedButton).toBeVisible();
  await expect(removeButton).toBeVisible();

  // Click Embed PDF in the bubble menu -> inline embedded PDF viewer appears, replacing the pill.
  await embedButton.click();
  const pdfNode = page.locator('.pdf-node');
  await expect(pdfNode).toBeVisible();
  await expect(pdfNode.locator('canvas[data-page="1"]')).toBeVisible();
  await expect(pill).toHaveCount(0);

  // Capture visual QA screenshot of the inline embedded PDF created from the bubble menu.
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'pdf-pill-embedded-from-menu.png') });

  // Return the embedded PDF back to a link pill via "Show as link".
  await pdfNode.getByRole('button', { name: 'Show as link' }).click();
  await expect(pdfNode).toHaveCount(0);
  await expect(pill).toBeVisible();

  // Click the restored pill -> bubble menu appears without opening the dialog, then Remove attachment deletes the pill.
  await pill.click();
  await expect(dialog).toHaveCount(0);
  await expect(menu).toBeVisible();
  await expect(removeButton).toBeVisible();
  await removeButton.click();
  await expect(pill).toHaveCount(0);
  await expect(editor).toHaveText('Before');
});

test('published mode PDF attachment pill opens lightbox directly on single-click', async ({ page }) => {
  await mockSharedApis(page);

  await page.route('**/api/notes/file*', (route) =>
    route.fulfill({
      json: {
        path: 'C7801/test.md',
        frontmatter: { state: 'published', title: 'Stability Report Review' },
        content: `[report.pdf](${PDF_URL})`,
      },
    }),
  );

  await page.goto('http://localhost:5173/note?space=1&path=C7801/test.md');
  const pill = page.locator(`.note-body a[href="${PDF_URL}"]`);
  await expect(pill).toBeVisible();

  await pill.click();
  const dialog = page.getByRole('dialog', { name: 'report.pdf' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('canvas[data-page="1"]')).toBeVisible();
  await expect(page.getByRole('toolbar', { name: 'Link actions' })).toHaveCount(0);
});

test('initial click on a PDF pill right after load and reload opens the bubble menu immediately without focusing text first', async ({ page }) => {
  await mockSharedApis(page);

  const content = `[SPIRIT.PDF](${PDF_URL})\n\nasdfa\n\n[JP3.pdf](${PDF_URL_2})\n\nasdadfasf`;
  await page.route('**/api/notes/file*', (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      return route.fulfill({ json: { path: 'C7801/test.md', frontmatter: { state: 'draft', title: 'R70 - Spirit of Aura' }, content: body.content } });
    }
    return route.fulfill({
      json: { path: 'C7801/test.md', frontmatter: { state: 'draft', title: 'R70 - Spirit of Aura' }, content },
    });
  });

  await page.goto('http://localhost:5173/note?space=1&path=C7801/test.md');

  const editor = page.locator('.note-body');
  const pill1 = editor.locator(`a[href="${PDF_URL}"]:not([download])`);
  const pill2 = editor.locator(`a[href="${PDF_URL_2}"]:not([download])`);
  const menu = page.getByRole('toolbar', { name: 'Link actions' });
  const openLink = menu.getByRole('link', { name: 'Open' });
  const embedButton = menu.getByRole('button', { name: 'Embed PDF' });
  const removeButton = menu.getByRole('button', { name: 'Remove attachment' });
  const dialogs = page.getByRole('dialog');

  // Do NOT click `.note-body` first — verify the menu is hidden before any click.
  await expect(pill1).toBeVisible();
  await expect(pill2).toBeVisible();
  await expect(menu).toHaveCount(0);

  // Click the first pill directly while the editor is unfocused.
  await pill1.click();
  await expect(menu).toBeVisible();
  await expect(openLink).toBeVisible();
  await expect(embedButton).toBeVisible();
  await expect(removeButton).toBeVisible();
  await expect(dialogs).toHaveCount(0);

  // Remain visible past ProseMirror's 20ms focus timer and next animation frame.
  await page.waitForTimeout(100);
  await expect(menu).toBeVisible();
  const pill1Box = (await pill1.boundingBox())!;
  await expect
    .poll(async () => (await menu.boundingBox())?.y ?? -1)
    .toBeGreaterThanOrEqual(pill1Box.y + pill1Box.height);

  // Click the second pill directly: bubble menu stays visible and moves beneath the second pill.
  await pill2.click();
  await expect(menu).toBeVisible();
  await expect(dialogs).toHaveCount(0);
  const pill2Box = (await pill2.boundingBox())!;
  await expect
    .poll(async () => (await menu.boundingBox())?.y ?? -1)
    .toBeGreaterThanOrEqual(pill2Box.y + pill2Box.height);

  // Reload the page and click the first pill directly without focusing any text first.
  await page.reload();
  await expect(pill1).toBeVisible();
  await expect(menu).toHaveCount(0);

  await pill1.click();
  await expect(menu).toBeVisible();
  await expect(openLink).toBeVisible();
  await expect(embedButton).toBeVisible();
  await expect(removeButton).toBeVisible();
  await expect(dialogs).toHaveCount(0);
  await page.waitForTimeout(100);
  await expect(menu).toBeVisible();
});
