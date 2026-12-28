import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOTS_DIR = path.resolve(__dirname, '../screenshots');

const RULES_NOTE = 'CAD Rules/Autodesk Inventor CAD Rules.md';
const VAULT_ROOT = 'C:\\VaultWorkspace';
const BEAM_IPT = 'C:\\VaultWorkspace\\Projects\\P5002\\P5002-Deck-Beam.ipt';
const DECK_IAM = 'C:\\VaultWorkspace\\Projects\\P5002\\P5002-Deck.iam';
const SCRATCH_IPT = 'C:\\VaultWorkspace\\Scratch\\JR-Test.ipt';
const PROJECT_FOLDER = 'C:\\InventorProjects\\Deck Performance';

test.use({
  colorScheme: 'dark',
  viewport: { width: 1440, height: 900 },
});

type InventorVault = {
  enabled: boolean;
  use_vault: boolean;
  vault_folder: string | null;
  inventor_working_folder: string | null;
  rules_note_path: string;
};

type MockSpace = {
  id: number;
  name: string;
  status_flow: null;
  custom_fields_schema: unknown[];
  status_colors: Record<string, string>;
  rag_folders: string[];
  mcp_settings: { inventor_vault: InventorVault; [key: string]: unknown };
};

function inventorVault(changes: Partial<InventorVault> = {}): InventorVault {
  return {
    enabled: true,
    use_vault: true,
    vault_folder: null,
    inventor_working_folder: null,
    rules_note_path: RULES_NOTE,
    ...changes,
  };
}

/**
 * Mocks the app shell for a generic "Marine Engineering" space. `GET /api/spaces` serves `state.space`, and
 * `PUT /api/spaces/1` merges its body into it (recorded in `state.puts`), so MCP settings round-trip like the backend.
 */
async function mockBaseApp(
  page: Page,
  options?: { notes?: { path: string; title: string }[]; tree?: unknown; inventorVault?: Partial<InventorVault> },
) {
  const state: { space: MockSpace; puts: Array<Record<string, unknown>> } = {
    space: {
      id: 1,
      name: 'Marine Engineering',
      status_flow: null,
      custom_fields_schema: [],
      status_colors: {},
      rag_folders: [VAULT_ROOT],
      mcp_settings: { inventor_vault: inventorVault(options?.inventorVault) },
    },
    puts: [],
  };
  const notes = options?.notes ?? [];
  const tree = options?.tree ?? {
    space_id: 1,
    content: {
      name: 'content',
      path: '',
      is_project: false,
      is_reference: false,
      project_id: null,
      folders: [
        {
          name: 'P5002',
          path: 'P5002',
          is_project: true,
          is_reference: false,
          project_id: 1,
          folders: [],
          notes: [{ path: 'P5002/Deck Notes.md', title: 'Deck Notes' }],
        },
        {
          name: 'CAD Rules',
          path: 'CAD Rules',
          is_project: false,
          is_reference: true,
          project_id: null,
          folders: [],
          notes: [{ path: RULES_NOTE, title: 'Autodesk Inventor CAD Rules' }],
        },
      ],
      notes: [],
    },
    templates: [],
  };

  await page.route(
    (url) => url.pathname === '/api/spaces' || url.pathname.startsWith('/api/spaces/'),
    (route) => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        state.puts.push(body);
        state.space = { ...state.space, ...body } as MockSpace;
        return route.fulfill({ json: state.space });
      }
      return route.fulfill({ json: [state.space] });
    },
  );
  await page.route('**/api/projects*', (route) =>
    route.fulfill({
      json: [{ id: 1, code: 'P5002', name: 'Deck Performance', description: '', color: '#56C8A8', active: true }],
    }),
  );
  await page.route('**/api/prompts*', (route) =>
    route.fulfill({
      json: [
        {
          id: 1,
          space_id: 1,
          command: '/vault-learn',
          description: 'Inspect Vault CAD models and propose CAD Rules',
          instruction: 'Search Vault, inspect real models headlessly, and propose rules.',
        },
      ],
    }),
  );
  await page.route('**/api/models*', (route) => route.fulfill({ json: ['claude-opus-5-5', 'gemini-2.5-pro'] }));
  await page.route('**/health', (route) => route.fulfill({ json: { chat_model: 'claude-opus-5-5' } }));
  await page.route('**/api/chat/history*', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { space_id: 1, threads: [], active_id: null } })
      : route.fulfill({ json: route.request().postDataJSON() }),
  );
  await page.route('**/api/tree*', (route) => route.fulfill({ json: tree }));
  await page.route('**/api/views*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/tasks*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/triage*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/notes/recent*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/voice/recording/status*', (route) =>
    route.fulfill({ json: { is_recording: false, is_paused: false, is_processing: false } }),
  );
  await page.route((url) => url.pathname === '/api/notes', (route) => route.fulfill({ json: notes }));
  return state;
}

function streamDone(reply: string) {
  return JSON.stringify({ type: 'done', response: { reply, proposed_edits: [], written_paths: [], tool_calls: [] } }) + '\n';
}

test('cad-mode-toggle persists across reload, updates CAD context chip across modes, and sends cad_mode in /api/chat/stream', async ({
  page,
}) => {
  await mockBaseApp(page);

  const streamPayloads: Array<{ cad_mode?: boolean; access_mode?: string }> = [];
  await page.route((url) => url.pathname === '/api/chat/stream', (route) => {
    streamPayloads.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: streamDone('CAD tools acknowledged.') });
  });

  await page.goto('http://localhost:5173/');

  const composer = page.getByTestId('chat-composer');
  const cadToggle = composer.getByTestId('cad-mode-toggle');
  await expect(cadToggle).toBeVisible();
  await expect(cadToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(composer.getByTestId('cad-mode-chip')).toHaveCount(0);

  // Enable CAD mode (default access mode is ask_first)
  await cadToggle.click();
  await expect(cadToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(composer.getByTestId('cad-mode-chip')).toHaveText('CAD: rules & proposals');

  // Switch access modes and verify CAD status chip updates
  await composer.getByRole('button', { name: 'Read only' }).click();
  await expect(composer.getByTestId('cad-mode-chip')).toHaveText('CAD: read & inspect');

  await composer.getByRole('button', { name: 'Write directly' }).click();
  await expect(composer.getByTestId('cad-mode-chip')).toHaveText('CAD: live Inventor & Vault');

  // Reload and confirm persistence in localStorage ("copilot.cadMode")
  expect(await page.evaluate(() => localStorage.getItem('copilot.cadMode'))).toBe('true');
  await page.reload();

  await expect(page.getByTestId('cad-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('cad-mode-chip')).toHaveText('CAD: live Inventor & Vault');

  // Send message with CAD mode enabled
  const input = page.getByRole('textbox', { name: 'Ask a question' });
  await input.fill('Check Vault status');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('CAD tools acknowledged.')).toBeVisible();
  expect(streamPayloads).toHaveLength(1);
  expect(streamPayloads[0].cad_mode).toBe(true);
  expect(streamPayloads[0].access_mode).toBe('write_directly');

  // Toggle CAD mode off and send again
  await page.getByTestId('cad-mode-toggle').click();
  await expect(page.getByTestId('cad-mode-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('cad-mode-chip')).toHaveCount(0);

  await input.fill('Standard note query');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('CAD tools acknowledged.')).toHaveCount(2);
  expect(streamPayloads).toHaveLength(2);
  expect(streamPayloads[1].cad_mode).toBe(false);
});

test('CAD context chip follows the space MCP settings: live Inventor without Vault, and disabled in MCP servers', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('copilot.cadMode', 'true');
    localStorage.setItem('copilot.accessMode', 'write_directly');
  });

  // Inventor working folder mode (use_vault: false)
  await mockBaseApp(page, { inventorVault: { use_vault: false, inventor_working_folder: 'C:\\InventorProjects' } });
  await page.goto('http://localhost:5173/');
  const composer = page.getByTestId('chat-composer');
  const chip = composer.getByTestId('cad-mode-chip');
  await expect(chip).toHaveText('CAD: live Inventor');
  await composer.getByRole('button', { name: 'Ask first' }).click();
  await expect(chip).toHaveText('CAD: rules & proposals');
  await composer.getByRole('button', { name: 'Write directly' }).click();
  await expect(chip).toHaveText('CAD: live Inventor');

  // The link switched off in Space preferences -> MCP servers
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mockBaseApp(page, { inventorVault: { enabled: false } });
  await page.reload();
  await expect(page.getByTestId('cad-mode-chip')).toHaveText('CAD: disabled in MCP servers');
  await page.getByTestId('chat-composer').getByRole('button', { name: 'Read only' }).click();
  await expect(page.getByTestId('cad-mode-chip')).toHaveText('CAD: disabled in MCP servers');
});

test('streamed CAD turn renders human-readable tool labels, CAD rules note diff, and VaultCheckinCard with 409 conflict & retry', async ({
  page,
}) => {
  await mockBaseApp(page);

  // Give the chat column a slightly wider width for a clean screenshot of both cards
  await page.addInitScript(() => {
    localStorage.setItem('copilot.paneWidths', JSON.stringify({ left: 250, task: 400, chat: 540 }));
    localStorage.setItem('copilot.cadMode', 'true');
    localStorage.setItem('copilot.accessMode', 'write_directly');
  });

  const streamPayloads: Array<{ messages: Array<{ role: string; content: string }>; cad_mode?: boolean }> = [];
  let streamTurn = 0;

  const ruleArgs = { topic: 'Deck Parameters', rule_title: 'P5002 Deck Beam Naming & Camber' };
  const checkinArgs = { paths: [BEAM_IPT, DECK_IAM] };

  await page.route((url) => url.pathname === '/api/chat/stream', (route) => {
    streamPayloads.push(route.request().postDataJSON());
    streamTurn += 1;

    if (streamTurn === 1) {
      const events = [
        {
          type: 'tool_start',
          id: 't1',
          name: 'mcp__cad__vault_search',
          arguments: { query: 'P5002-Deck', vault_folder: '$/Projects/P5002' },
        },
        { type: 'tool_end', id: 't1', name: 'mcp__cad__vault_search', ok: true },
        {
          type: 'tool_start',
          id: 't2',
          name: 'mcp__cad__cad_inspect_file',
          arguments: { path: '$/Projects/P5002/P5002-Deck-Beam.ipt' },
        },
        { type: 'tool_end', id: 't2', name: 'mcp__cad__cad_inspect_file', ok: true },
        { type: 'tool_start', id: 't3', name: 'mcp__cad__propose_cad_rule', arguments: ruleArgs },
        { type: 'tool_end', id: 't3', name: 'mcp__cad__propose_cad_rule', ok: true },
        { type: 'tool_start', id: 't4', name: 'mcp__cad__vault_propose_checkin', arguments: checkinArgs },
        { type: 'tool_end', id: 't4', name: 'mcp__cad__vault_propose_checkin', ok: true },
        {
          type: 'done',
          response: {
            reply:
              'Inspected **P5002-Deck-Beam.ipt** and **P5002-Deck.iam**. I have drafted a rule update in your CAD rules note and prepared a bottom-up Vault check-in proposal. Save **P5002-Deck-Beam.ipt** in Inventor before clicking **Approve Check-In**.',
            tool_calls: [
              {
                name: 'mcp__cad__vault_search',
                arguments: { query: 'P5002-Deck', vault_folder: '$/Projects/P5002' },
                ok: true,
              },
              { name: 'mcp__cad__cad_inspect_file', arguments: { path: '$/Projects/P5002/P5002-Deck-Beam.ipt' }, ok: true },
              { name: 'mcp__cad__propose_cad_rule', arguments: ruleArgs, ok: true },
              { name: 'mcp__cad__vault_propose_checkin', arguments: checkinArgs, ok: true },
            ],
            proposed_edits: [
              {
                path: RULES_NOTE,
                content:
                  '# Autodesk Inventor CAD Rules\n\n## P5002 Deck Beam Naming & Camber\n\n- Prefix automated cutouts and work planes with `JR-`.\n- Reference `DeckCamber_mm` from the master skeleton parameter table.\n',
                frontmatter: { title: 'Autodesk Inventor CAD Rules', type: 'cad-rule', state: 'published', tags: ['cad', 'inventor'] },
                previous_content: '# Autodesk Inventor CAD Rules\n',
                previous_frontmatter: { title: 'Autodesk Inventor CAD Rules', type: 'cad-rule', state: 'published', tags: ['cad', 'inventor'] },
                base_hash: 'rules-hash-1',
              },
            ],
            proposed_checkins: [
              {
                files: [
                  {
                    path: BEAM_IPT,
                    vault_path: '$/Projects/P5002/P5002-Deck-Beam.ipt',
                    file_hash: 'abc123def456',
                    kind: 'part',
                    is_new: false,
                    current_version: 4,
                    checked_out_to_me: true,
                    child_vault_paths: [],
                  },
                  {
                    path: DECK_IAM,
                    vault_path: '$/Projects/P5002/P5002-Deck.iam',
                    file_hash: '789xyz000111',
                    kind: 'assembly',
                    is_new: false,
                    current_version: 2,
                    checked_out_to_me: true,
                    child_vault_paths: ['$/Projects/P5002/P5002-Deck-Beam.ipt', '$/Projects/P5002/P5002-Deck-Planking.ipt'],
                  },
                ],
                comment: 'Updated JR-deck-camber beam cutout for P5002',
                keep_checked_out: false,
                dirty_documents: [BEAM_IPT],
                warnings: ['P5002-Deck-Beam.ipt has unsaved edits in Inventor — save before approving check-in.'],
              },
            ],
            written_paths: [],
          },
        },
      ];
      return route.fulfill({
        status: 200,
        contentType: 'application/x-ndjson',
        body: events.map((e) => JSON.stringify(e)).join('\n') + '\n',
      });
    }

    return route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: streamDone('Check-in recorded in conversation history.'),
    });
  });

  const checkinRequests: Array<{ space_id: number; files: unknown[]; comment: string; keep_checked_out: boolean }> = [];
  let checkinAttempt = 0;

  await page.route((url) => url.pathname === '/api/cad/apply-checkin', (route) => {
    checkinRequests.push(route.request().postDataJSON());
    checkinAttempt += 1;

    if (checkinAttempt === 1) {
      return route.fulfill({ status: 409, json: { detail: 'Save in Inventor first: unsaved edits in P5002-Deck-Beam.ipt' } });
    }
    if (checkinAttempt === 2) {
      return route.fulfill({
        status: 200,
        json: { ok: false, results: [], error: "Vault isn't reachable: Inventor Vault add-in session expired" },
      });
    }
    return route.fulfill({
      status: 200,
      json: {
        ok: true,
        results: [
          { path: BEAM_IPT, vault_path: '$/Projects/P5002/P5002-Deck-Beam.ipt', version: 5, ok: true },
          { path: DECK_IAM, vault_path: '$/Projects/P5002/P5002-Deck.iam', version: 3, ok: true },
        ],
      },
    });
  });

  await page.goto('http://localhost:5173/');

  const input = page.getByRole('textbox', { name: 'Ask a question' });
  await input.fill('/vault-learn $/Projects/P5002 inspect Deck-Beam and prepare Vault check-in');
  await page.getByRole('button', { name: 'Send' }).click();

  // Wait for final reply + cards
  const card = page.getByTestId('vault-checkin-card');
  await expect(card).toBeVisible({ timeout: 8000 });

  // Expand tool calls and verify human-readable labels (no raw mcp__cad__ prefix)
  const toolSummary = page.locator('summary', { hasText: 'Used 4 tools' });
  await expect(toolSummary).toBeVisible();
  await toolSummary.click();
  await expect(page.getByText('Searching Vault')).toBeVisible();
  await expect(page.getByText('Inspecting CAD file')).toBeVisible();
  await expect(page.getByText('Proposing CAD rule')).toBeVisible();
  await expect(page.getByText('Proposing Vault check-in')).toBeVisible();
  await expect(page.getByText('mcp__cad__')).toHaveCount(0);

  // propose_cad_rule diff targets the linked CAD rules note
  await expect(page.getByText('NOTE EDIT')).toBeVisible();
  await expect(page.getByText('CAD Rules / Autodesk Inventor CAD Rules.md')).toBeVisible();

  // Verify VaultCheckinCard details
  await expect(card.getByText('VAULT CHECK-IN', { exact: true })).toBeVisible();
  await expect(card.getByText('Waiting for approval', { exact: true })).toBeVisible();
  await expect(card.getByText('.IPT', { exact: true })).toBeVisible();
  await expect(card.getByText('.IAM', { exact: true })).toBeVisible();
  await expect(card.getByText('$/Projects/P5002/P5002-Deck-Beam.ipt', { exact: true })).toBeVisible();
  await expect(card.getByText('$/Projects/P5002/P5002-Deck.iam', { exact: true })).toBeVisible();
  await expect(card.getByText('v4 -> v5', { exact: true })).toBeVisible();
  await expect(card.getByText('v2 -> v3', { exact: true })).toBeVisible();
  await expect(card.getByText('2 CAD links', { exact: true })).toBeVisible();
  await expect(card.getByText('Unsaved in Inventor', { exact: true })).toBeVisible();
  await expect(card.getByText(/has unsaved edits in Inventor/)).toBeVisible();

  // Capture visual sign-off screenshot showing CAD toggle, tool calls, EditCard, and VaultCheckinCard
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  await card.scrollIntoViewIfNeeded();
  // Settle at the end of the chat, so the "Jump to bottom" pill doesn't cover the card's buttons
  const jump = page.getByRole('button', { name: 'Jump to bottom' });
  await page.waitForTimeout(300);
  if (await jump.isVisible()) {
    await jump.click();
    await expect(jump).toHaveCount(0);
  }
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'cad-mode-chat-checkin-card.png') });

  // Edit comment and check "Keep checked out"
  const commentInput = card.getByTestId('vault-checkin-comment');
  await expect(commentInput).toHaveValue('Updated JR-deck-camber beam cutout for P5002');
  await commentInput.fill('Saved in Inventor: P5002 deck beam camber + JR cutout');

  const keepCheckbox = card.getByTestId('vault-checkin-keep');
  await expect(keepCheckbox).not.toBeChecked();
  await keepCheckbox.check();

  // 1st click: 409 conflict (dirty document)
  await card.getByTestId('vault-checkin-approve').click();
  await expect(card.getByText('Could not check in')).toBeVisible();
  await expect(card.getByRole('alert')).toContainText('Save in Inventor first: unsaved edits in P5002-Deck-Beam.ipt');

  // 2nd click: HTTP 200 { ok: false, error: ... } also transitions cleanly to error state
  await card.getByTestId('vault-checkin-approve').click();
  await expect(card.getByText('Could not check in')).toBeVisible();
  await expect(card.getByRole('alert')).toContainText('Inventor Vault add-in session expired');

  // 3rd click: succeeds
  await card.getByTestId('vault-checkin-approve').click();
  await expect(card.getByText('Checked in')).toBeVisible();
  await expect(card.getByTestId('vault-checkin-approve')).toHaveCount(0);
  await expect(commentInput).toBeDisabled();
  await expect(keepCheckbox).toBeDisabled();

  expect(checkinRequests).toHaveLength(3);
  expect(checkinRequests[2].space_id).toBe(1);
  expect(checkinRequests[2].comment).toBe('Saved in Inventor: P5002 deck beam camber + JR cutout');
  expect(checkinRequests[2].keep_checked_out).toBe(true);
  expect(checkinRequests[2].files).toHaveLength(2);

  // Next chat turn includes approved check-in outcome in historyContent()
  await input.fill('Confirm next steps');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Check-in recorded in conversation history.')).toBeVisible();

  const assistantHistory = streamPayloads[1].messages.find((m) => m.role === 'assistant')?.content ?? '';
  expect(assistantHistory).toContain(
    '[The user approved and checked into Vault: $/Projects/P5002/P5002-Deck-Beam.ipt, $/Projects/P5002/P5002-Deck.iam]',
  );
});

test('VaultCheckinCard supports rejecting a proposed check-in and records rejection in history', async ({ page }) => {
  await mockBaseApp(page);

  await page.addInitScript(() => {
    localStorage.setItem('copilot.cadMode', 'true');
  });

  const streamPayloads: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  let turn = 0;

  await page.route((url) => url.pathname === '/api/chat/stream', (route) => {
    streamPayloads.push(route.request().postDataJSON());
    turn += 1;
    const response =
      turn === 1
        ? {
            reply: 'Ready to check in new scratch part.',
            proposed_edits: [],
            proposed_checkins: [
              {
                files: [
                  {
                    path: SCRATCH_IPT,
                    vault_path: null,
                    file_hash: 'deadbeef',
                    kind: 'part',
                    is_new: true,
                    current_version: null,
                    checked_out_to_me: false,
                    child_vault_paths: [],
                  },
                ],
                comment: 'Initial scratch part',
                keep_checked_out: false,
                dirty_documents: [],
                warnings: [],
              },
            ],
            written_paths: [],
            tool_calls: [],
          }
        : { reply: 'Understood, leaving it local.', proposed_edits: [], written_paths: [], tool_calls: [] };
    return route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: JSON.stringify({ type: 'done', response }) + '\n',
    });
  });

  await page.goto('http://localhost:5173/');
  const input = page.getByRole('textbox', { name: 'Ask a question' });
  await input.fill('Propose check-in for scratch part');
  await page.getByRole('button', { name: 'Send' }).click();

  const card = page.getByTestId('vault-checkin-card');
  await expect(card).toBeVisible({ timeout: 8000 });
  await expect(card.getByText('New file')).toBeVisible();
  await expect(card.getByText('Not checked out to you')).toBeVisible();

  await card.getByTestId('vault-checkin-reject').click();
  await expect(card.getByText('Rejected')).toBeVisible();
  await expect(card.getByTestId('vault-checkin-approve')).toHaveCount(0);

  await input.fill('Keep it local for now');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Understood, leaving it local.')).toBeVisible();

  const assistantHistory = streamPayloads[1].messages.find((m) => m.role === 'assistant')?.content ?? '';
  expect(assistantHistory).toContain(`[The user rejected the Vault check-in of ${SCRATCH_IPT}]`);
});

test('/space-preferences#mcp-servers configures the Autodesk Inventor & Vault link: folders, Vault-less mode, rules note', async ({
  page,
}) => {
  let addinInstalled = false;
  let treeRequests = 0;
  let currentNotes = [
    { path: 'P5002/Deck Notes.md', title: 'Deck Notes' },
    { path: 'Engineering/Fastener Standards.md', title: 'Fastener Standards' },
  ];

  const state = await mockBaseApp(page);
  const settings = () => state.space.mcp_settings.inventor_vault;

  // Override notes & tree to reflect live updates after the CAD rules note is created
  await page.route((url) => url.pathname === '/api/notes', (route) => route.fulfill({ json: currentNotes }));
  await page.route('**/api/tree*', (route) => {
    treeRequests += 1;
    const ruleNotes = currentNotes.filter((n) => n.path.startsWith('CAD Rules/'));
    const folders = [
      {
        name: 'P5002',
        path: 'P5002',
        is_project: true,
        is_reference: false,
        project_id: 1,
        folders: [],
        notes: [{ path: 'P5002/Deck Notes.md', title: 'Deck Notes' }],
      },
      ...(ruleNotes.length > 0
        ? [{ name: 'CAD Rules', path: 'CAD Rules', is_project: false, is_reference: true, project_id: null, folders: [], notes: ruleNotes }]
        : []),
    ];
    return route.fulfill({
      json: {
        space_id: 1,
        content: { name: 'content', path: '', is_project: false, is_reference: false, project_id: null, folders, notes: [] },
        templates: [],
      },
    });
  });

  const statusUrls: string[] = [];
  await page.route((url) => url.pathname === '/api/cad/status', (route) => {
    statusUrls.push(route.request().url());
    const s = settings();
    const workingFolder = s.use_vault ? s.vault_folder : s.inventor_working_folder;
    return route.fulfill({
      json: {
        inventor: {
          ok: true,
          running: true,
          modal_dialog_blocking: false,
          version: '2025.2',
          active_project_folder: PROJECT_FOLDER,
          documents: [
            { path: DECK_IAM, name: 'P5002-Deck.iam', type: 'assembly', dirty: false, read_only: false, active: true },
            { path: BEAM_IPT, name: 'P5002-Deck-Beam.ipt', type: 'part', dirty: true, read_only: false, active: false },
          ],
        },
        vault: !s.use_vault
          ? { ok: true, skipped: true, reason: 'Inventor working folder mode: Vault is not used.' }
          : addinInstalled
            ? {
                ok: true,
                connected: true,
                auth_source: 'inventor_addin',
                server: 'VAULT-SRV01',
                vault_name: 'Engineering',
                user_name: 'designer',
                local_root: workingFolder,
                local_root_exists: true,
              }
            : {
                ok: true,
                connected: false,
                auth_source: 'local_workspace',
                local_root: workingFolder,
                local_root_exists: workingFolder !== null,
                reason: 'Inventor Vault add-in is not yet installed; using the local working folder.',
              },
        bridge_built: true,
        addin_installed: addinInstalled,
        settings: s,
        working_folder: workingFolder,
        working_folder_exists: workingFolder !== null,
        rules_note_exists: currentNotes.some((n) => n.path === s.rules_note_path),
      },
    });
  });

  const checkedPaths: string[] = [];
  await page.route((url) => url.pathname === '/api/local-files/check', (route) => {
    const p = new URL(route.request().url()).searchParams.get('path') ?? '';
    checkedPaths.push(p);
    return route.fulfill({ json: { exists: true, type: 'directory', name: p.split('\\').pop(), path: p } });
  });

  const pickBodies: Array<{ initial_path?: string | null; title?: string | null }> = [];
  await page.route((url) => url.pathname === '/api/local-files/pick-folder', (route) => {
    pickBodies.push(route.request().postDataJSON());
    // First pick (on this PC) returns a folder; the second simulates a remote browser, which the backend refuses.
    return pickBodies.length === 1
      ? route.fulfill({ json: { path: VAULT_ROOT } })
      : route.fulfill({ status: 403, json: { detail: 'Only available on this computer' } });
  });

  await page.route((url) => url.pathname === '/api/cad/install-addin', (route) => {
    addinInstalled = true;
    return route.fulfill({
      json: {
        ok: true,
        manifest: 'C:\\Users\\designer\\AppData\\Roaming\\Autodesk\\Inventor 2025\\Addins\\DailyCopilot.VaultBridge.addin',
        restart_inventor: true,
      },
    });
  });

  let ensureBody: { space_id?: number } | null = null;
  await page.route((url) => url.pathname === '/api/cad/ensure-rules-note', (route) => {
    ensureBody = route.request().postDataJSON();
    currentNotes = [...currentNotes, { path: RULES_NOTE, title: 'Autodesk Inventor CAD Rules' }];
    const mcp_settings = { ...state.space.mcp_settings, inventor_vault: { ...settings(), rules_note_path: RULES_NOTE } };
    state.space = { ...state.space, mcp_settings };
    return route.fulfill({ json: { path: RULES_NOTE, created: true, mcp_settings } });
  });

  await page.goto('http://localhost:5173/space-preferences#mcp-servers');

  const section = page.locator('#mcp-servers');
  await expect(section).toBeVisible();
  await expect(section.getByRole('heading', { name: 'MCP servers' })).toBeVisible();
  const card = section.getByTestId('mcp-card-inventor-vault');
  await expect(card.getByRole('heading', { name: 'Autodesk Inventor & Vault link' })).toBeVisible();
  await expect(card.getByTestId('mcp-inventor-enabled')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('import-claude-cad-memory')).toHaveCount(0);
  await expect(section.getByText(/Claude/)).toHaveCount(0);
  await expect(section.getByText(/Spirit/)).toHaveCount(0);
  await expect.poll(() => statusUrls.some((u) => u.includes('space_id=1'))).toBe(true);

  // Live status: Inventor 2025 + Vault Basic 2025 (Vault directory mode is the default)
  await expect(card.getByTestId('cad-workspace-mode').getByRole('button', { name: 'Vault directory' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(card.getByText('AUTODESK INVENTOR 2025', { exact: true })).toBeVisible();
  await expect(card.getByText('Running', { exact: true })).toBeVisible();
  await expect(card.getByText('P5002-Deck.iam', { exact: true })).toBeVisible();
  await expect(card.getByText('P5002-Deck-Beam.ipt', { exact: true })).toBeVisible();
  await expect(card.getByText('Unsaved', { exact: true })).toBeVisible();
  await expect(card.getByText('AUTODESK VAULT BASIC 2025', { exact: true })).toBeVisible();
  await expect(card.getByText('Local Workspace', { exact: true })).toBeVisible();
  await expect(card.getByTestId('install-inventor-addin')).toBeVisible();

  // Rules note: default not created yet, so it shows as such with the Create button
  const select = card.getByTestId('cad-rules-note-select');
  await expect(select).toHaveValue(RULES_NOTE);
  await expect(select.locator('option', { hasText: '(not created yet)' })).toHaveCount(1);
  await expect(card.getByTestId('ensure-cad-rules-note')).toHaveText('Create "Autodesk Inventor CAD Rules" note');
  await expect(card.getByTestId('open-cad-rules-note')).toHaveCount(0);

  // Browse… (native picker) fills the folder, Save validates it and stores it as vault_folder
  const folderInput = card.getByTestId('cad-working-folder-input');
  await expect(folderInput).toHaveAttribute('placeholder', 'e.g. C:\\VaultWorkspace');
  await card.getByTestId('browse-cad-folder').click();
  await expect(folderInput).toHaveValue(VAULT_ROOT);
  expect(pickBodies[0].initial_path).toBeNull();
  await card.getByTestId('save-cad-folder').click();
  await expect(card.getByText('Saved.', { exact: true })).toBeVisible();
  expect(checkedPaths).toContain(VAULT_ROOT);
  expect(settings().vault_folder).toBe(VAULT_ROOT);
  expect(settings().use_vault).toBe(true);
  await expect(card.getByRole('button', { name: 'Clear' })).toBeVisible();
  await expect(card.locator('dd', { hasText: VAULT_ROOT })).toBeVisible();

  // Visual sign-off screenshot of the MCP servers section
  // (a tall viewport, so the whole section fits in the shot)
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 1600 });
  await section.scrollIntoViewIfNeeded();
  await section.screenshot({ path: path.join(SCREENSHOTS_DIR, 'space-preferences-mcp-servers.png') });
  await page.setViewportSize({ width: 1440, height: 900 });

  // Install Inventor Bridge Add-in
  await card.getByTestId('install-inventor-addin').click();
  await expect(card.getByText(/Restart Inventor 2025 once/)).toBeVisible();
  await expect(card.getByText('Inventor Add-in', { exact: true })).toBeVisible();
  await expect(card.getByText('VAULT-SRV01 / Engineering')).toBeVisible();
  await expect(card.getByTestId('install-inventor-addin')).toHaveCount(0);

  // Switch to Inventor working folder (no Vault): saves at once and drops the Vault box
  const putsBefore = state.puts.length;
  await card.getByRole('button', { name: 'Inventor working folder (no Vault)' }).click();
  await expect(card.getByRole('button', { name: 'Inventor working folder (no Vault)' })).toHaveAttribute('aria-pressed', 'true');
  expect(state.puts.length).toBe(putsBefore + 1);
  expect(settings().use_vault).toBe(false);
  expect(settings().vault_folder).toBe(VAULT_ROOT); // the Vault folder is kept for switching back
  await expect(card.getByText('AUTODESK VAULT BASIC 2025', { exact: true })).toHaveCount(0);
  await expect(card.getByTestId('cad-no-vault-note')).toContainText('Vault check-out / check-in is bypassed');
  await expect(folderInput).toHaveValue('');
  await expect(folderInput).toHaveAttribute('placeholder', 'e.g. C:\\InventorProjects');

  // Remote browser: the picker is refused with 403, so a hint asks to type/paste the path
  await card.getByTestId('browse-cad-folder').click();
  await expect(card.getByText(/Type or paste the folder path instead/)).toBeVisible();

  // Use active Inventor project folder quick-fill, then Save as inventor_working_folder
  const fill = card.getByTestId('use-inventor-project-folder');
  await expect(fill).toBeVisible();
  await fill.click();
  await expect(folderInput).toHaveValue(PROJECT_FOLDER);
  await expect(fill).toHaveCount(0);
  await card.getByTestId('save-cad-folder').click();
  await expect(card.getByText('Saved.', { exact: true })).toBeVisible();
  expect(settings().inventor_working_folder).toBe(PROJECT_FOLDER);

  // Link any note of the space as the CAD rules note
  await select.selectOption('Engineering/Fastener Standards.md');
  await expect.poll(() => settings().rules_note_path).toBe('Engineering/Fastener Standards.md');
  const openNote = card.getByTestId('open-cad-rules-note');
  await expect(openNote).toBeVisible();
  await expect(openNote).toHaveAttribute('href', /path=Engineering%2FFastener\+Standards\.md/);
  await expect(select.locator('option', { hasText: '(not created yet)' })).toHaveCount(0);

  // Create "Autodesk Inventor CAD Rules" note: links it and refreshes the sidebar tree
  const treeCountBefore = treeRequests;
  await card.getByTestId('ensure-cad-rules-note').click();
  await expect(card.getByText(/Created and linked/)).toBeVisible();
  expect(ensureBody).toEqual({ space_id: 1 });
  await expect(select).toHaveValue(RULES_NOTE);
  expect(settings().rules_note_path).toBe(RULES_NOTE);
  await expect(card.getByTestId('ensure-cad-rules-note')).toHaveCount(0);
  await expect(card.getByTestId('open-cad-rules-note')).toHaveAttribute('href', /Autodesk\+Inventor\+CAD\+Rules\.md/);
  await expect.poll(() => treeRequests).toBeGreaterThan(treeCountBefore);
  await expect(page.getByRole('navigation', { name: 'Page tree' }).getByText('CAD Rules', { exact: true })).toBeVisible();

  // Switching the link off hides its configuration and saves enabled: false
  await card.getByTestId('mcp-inventor-enabled').click();
  await expect(card.getByTestId('mcp-inventor-enabled')).toHaveAttribute('aria-checked', 'false');
  expect(settings().enabled).toBe(false);
  await expect(card.getByText(/Switched off for this space/)).toBeVisible();
  await expect(card.getByTestId('cad-workspace-mode')).toHaveCount(0);
  await card.getByTestId('mcp-inventor-enabled').click();
  await expect(card.getByTestId('cad-workspace-mode')).toBeVisible();
  expect(settings().enabled).toBe(true);
});
