/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect, type Page, type Route } from "@playwright/test";

import { Mock, mockApi } from "./fixtures";
import { nav } from "./helpers";

/**
 * The Co-Pilot side of the mocked backend: models, saved prompts, the shared chat history (GET / PUT / PATCH links), note
 * edits, and a stream the test drives line by line. Playwright's `route.fulfill` can only answer in one piece, so
 * `/api/chat/stream` is faked in the page (`installStream`): a real `Response` over a `ReadableStream` that the test feeds
 * with `emit` / `finish`, and that errors with an AbortError when the app aborts the fetch, as the browser would.
 */

export const RUDDER = "C7801/Design/Rudder stock scantlings.md";
export const BOOKLET = "C7801/Design/Stability booklet.md";
export const MEETING = "C7801/Meetings/Weekly sync.md";

export const PROMPTS = [
  { id: 1, command: "/prep", space_id: 1, description: "Draft meeting prep brief", instruction: "Draft a prep brief for the meeting described below.", whiteboard: null, created_at: "2026-12-01T09:00:00" },
  { id: 2, command: "/design-search", space_id: 1, description: "Search local space design archives", instruction: "Search the design archives for the topic below.", whiteboard: null, created_at: "2026-12-01T09:01:00" },
  { id: 3, command: "/rcd", space_id: 1, description: "Search RCD harmonized standards", instruction: "Search the RCD harmonized standards for the question below.", whiteboard: null, created_at: "2026-12-01T09:02:00" },
  { id: 4, command: "/online-research", space_id: 1, description: "Conduct deep technical investigation", instruction: "Research the topic below online and cite your sources.", whiteboard: null, created_at: "2026-12-01T09:03:00" },
];

export const MODELS = ["claude-opus-4-6", "claude-sonnet-4-6", "gemini/gemini-2.5-pro", "gemini/gemini-2.5-flash"];

const minutesAgo = (m: number) => Date.now() - m * 60_000;

export const userEntry = (content: string, extra: Record<string, unknown> = {}) => ({ role: "user", content, prompt: null, context: null, attachments: [], ...extra });
export const assistantEntry = (content: string, extra: Record<string, unknown> = {}) => ({ role: "assistant", content, edits: [], written: [], toolCalls: [], ...extra });

/** A small edit, as in the design: one line replaced by two. */
export const EDIT_SMALL = {
  path: "C7801/Meetings/2026-10-16.md",
  content: "## Agenda\n- [ ] Freeboard check vs ISO 12217-1\n- [ ] Confirm fwd hatch downflooding angle\n- [ ] Rudder stock review\n",
  frontmatter: {},
  previous_content: "## Agenda\n- [ ] Freeboard check (task #14)\n- [ ] Rudder stock review\n",
  previous_frontmatter: {},
  base_hash: "hash-1",
};
/** A long edit: 24 changed lines among unchanged ones, past the 14-row collapse. */
export const EDIT_LONG = (() => {
  const before = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the stability booklet`).join("\n");
  const after = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 && i < 24 ? `Line ${i + 1} REVISED against ISO 12217-1` : `Line ${i + 1} of the stability booklet`)).join("\n");
  return { path: BOOKLET, content: after, frontmatter: { title: "Stability booklet — freeboard check", state: "draft" }, previous_content: before, previous_frontmatter: { title: "Stability booklet — freeboard check", state: "draft" }, base_hash: "hash-2" };
})();
export const EDIT_NEW = { path: "C7801/Meetings/Prep brief.md", content: "# Prep brief\n\n- Freeboard\n", frontmatter: { title: "Prep brief" }, previous_content: null, previous_frontmatter: null, base_hash: null };

export class ChatState {
  threads: any[] = [];
  activeId: string | null = null;
  models = [...MODELS];
  refreshedModels = [...MODELS, "gemini/gemini-3-pro"];
  prompts = [...PROMPTS];
  failHistoryPut = false;
  /** Bodies of the PUTs and PATCHes the app sent. */
  puts: any[] = [];
  patches: { id: string; body: any }[] = [];
  refreshCalls = 0;
  /** What apply-edit answers: 200 (and the note is written), or an error status. */
  applyStatus = 200;
  applyDelay = 0;
  applied: any[] = [];

  /** The desktop's own threads, as saved by it: fields the mobile app does not know ride along (`checkins`, `pinnedBy`). */
  seed(opts: { applying?: boolean } = {}) {
    this.threads = [
      {
        id: "th1",
        title: "Check rudder scantlings vs class rules",
        createdAt: minutesAgo(200),
        updatedAt: minutesAgo(180),
        linkedNotes: [RUDDER],
        pinnedBy: "desktop",
        entries: [
          userEntry("Check the rudder stock scantlings against the class rules.", { context: `the note ${RUDDER}` }),
          assistantEntry("The **stock diameter** meets the rule minimum with 8% margin.\n\n| Item | Value |\n| --- | --- |\n| Rule min | 96 mm |\n| Design | 104 mm |", {
            toolCalls: [{ name: "read_note", arguments: { path: RUDDER }, ok: true }],
            checkins: [{ files: [], comment: "desktop vault check-in", keep_checked_out: false, dirty_documents: [], warnings: [], status: { state: "applying" } }],
          }),
          userEntry("And the skeg?"),
          assistantEntry("The skeg is fabricated, 95 kg at 4.4 m."),
        ],
      },
      {
        id: "th2",
        title: "Weekly prep for C7801",
        createdAt: minutesAgo(1500),
        updatedAt: minutesAgo(1400),
        entries: [
          userEntry("Prep me for the weekly.", { prompt: { command: "/prep", instruction: PROMPTS[0].instruction, rest: "the weekly" } }),
          assistantEntry("Drafted the prep brief. Review the proposed edit.", { edits: [{ ...EDIT_SMALL, status: { state: opts.applying ? "applying" : "pending" } }] }),
        ],
      },
      { id: "th3", title: "Old thread about the keel", createdAt: minutesAgo(9000), updatedAt: minutesAgo(8000), entries: [userEntry("Keel plates?"), assistantEntry("Ordered.")] },
    ];
    return this;
  }
}

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** Chat routes, registered after `mockApi`'s so they answer first; everything else falls through to it. */
export async function mockChat(page: Page, mock: Mock, chat: ChatState) {
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const method = req.method();
    let body: any;
    try {
      body = req.postDataJSON();
    } catch {
      body = undefined;
    }
    const q = url.searchParams;
    const record = () => mock.requests.push({ method, url: p + url.search, body });

    if (p === "/api/models" && method === "GET") return record(), json(route, chat.models);
    if (p === "/api/models/refresh" && method === "POST") {
      record();
      chat.refreshCalls++;
      chat.models = [...chat.refreshedModels];
      return json(route, { models: chat.models, refreshed: true });
    }
    if (p === "/api/prompts") return record(), json(route, chat.prompts);
    if (p === "/api/chat/history" && method === "GET") {
      record();
      const note = q.get("note_path");
      const threads = note ? chat.threads.filter((t) => (t.linkedNotes ?? []).includes(note)) : chat.threads;
      return json(route, { space_id: Number(q.get("space_id") ?? 1), threads, active_id: chat.activeId });
    }
    if (p === "/api/chat/history" && method === "PUT") {
      record();
      if (chat.failHistoryPut) return json(route, { detail: "disk full" }, 500);
      chat.puts.push(body);
      chat.threads = body.threads;
      chat.activeId = body.active_id;
      return json(route, { space_id: body.space_id, threads: body.threads, active_id: body.active_id });
    }
    const links = /^\/api\/chat\/history\/([^/]+)\/links$/.exec(p);
    if (links && method === "PATCH") {
      record();
      const id = decodeURIComponent(links[1]);
      chat.patches.push({ id, body });
      const thread = chat.threads.find((t) => t.id === id);
      if (!thread) return json(route, { detail: `No conversation ${id}` }, 404);
      thread.linkedNotes = body.linked_notes;
      thread.updatedAt = Date.now() + 1;
      return json(route, { id, linked_notes: thread.linkedNotes });
    }
    if (p === "/api/notes/apply-edit" && method === "POST") {
      record();
      chat.applied.push(body);
      if (chat.applyDelay) await new Promise((r) => setTimeout(r, chat.applyDelay));
      if (chat.applyStatus === 409) return json(route, { detail: "The note changed on disk since it was read." }, 409);
      if (chat.applyStatus !== 200) return json(route, { detail: "disk full" }, chat.applyStatus);
      mock.notes[body.path] = { frontmatter: { title: String(body.frontmatter?.title ?? body.path.split("/").pop()!.replace(/\.md$/, "")), state: "draft", ...body.frontmatter }, content: body.content, modified: new Date().toISOString() };
      return json(route, { path: body.path, written: true });
    }
    return route.fallback();
  });
}

/** In the page, before it loads: `/api/chat/stream` is answered by a stream the test controls. */
export async function installStream(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__stream = { requests: [] as any[], ctrls: [] as ReadableStreamDefaultController[], aborted: 0, fail: null as null | { status: number; detail: string } };
    const real = w.fetch.bind(w);
    w.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes("/api/chat/stream")) return real(input, init);
      w.__stream.requests.push(JSON.parse(String(init?.body ?? "{}")));
      if (w.__stream.fail) {
        const { status, detail } = w.__stream.fail;
        w.__stream.fail = null;
        w.__stream.ctrls.push(null);
        return Promise.resolve(new Response(JSON.stringify({ detail }), { status, headers: { "Content-Type": "application/json" } }));
      }
      let ctrl!: ReadableStreamDefaultController;
      const stream = new ReadableStream({ start: (c) => void (ctrl = c) });
      w.__stream.ctrls.push(ctrl);
      init?.signal?.addEventListener("abort", () => {
        w.__stream.aborted++;
        try {
          ctrl.error(new DOMException("Aborted", "AbortError"));
        } catch {
          /* already closed */
        }
      });
      return Promise.resolve(new Response(stream, { status: 200, headers: { "Content-Type": "application/x-ndjson" } }));
    };
  });
}

export const waitStream = (page: Page, n = 1) => page.waitForFunction((count) => (window as any).__stream.requests.length >= count, n);
/** Sends NDJSON lines on stream `idx`. */
export const emit = (page: Page, events: any[], idx = 0) =>
  page.evaluate(([evs, i]) => {
    const enc = new TextEncoder();
    for (const e of evs as any[]) (window as any).__stream.ctrls[i as number].enqueue(enc.encode(`${JSON.stringify(e)}\n`));
  }, [events, idx] as const);
/** Sends raw text (to cut a line across two chunks). */
export const emitRaw = (page: Page, text: string, idx = 0) =>
  page.evaluate(([t, i]) => (window as any).__stream.ctrls[i as number].enqueue(new TextEncoder().encode(t as string)), [text, idx] as const);
export const finish = (page: Page, idx = 0) => page.evaluate((i) => (window as any).__stream.ctrls[i].close(), idx);
export const streamRequests = (page: Page): Promise<any[]> => page.evaluate(() => (window as any).__stream.requests);
export const streamAborts = (page: Page): Promise<number> => page.evaluate(() => (window as any).__stream.aborted);
/** The next stream request is answered with an HTTP error. */
export const failNextStream = (page: Page, status: number, detail: string) => page.evaluate(([s, d]) => void ((window as any).__stream.fail = { status: s, detail: d }), [status, detail] as const);

/** A whole turn: the thought, a tool call, the streamed text, then `done`. */
export async function answer(page: Page, opts: { text: string; edits?: any[]; written?: string[]; tools?: { id: string; name: string; arguments: any; ok?: boolean }[] }, idx = 0) {
  const tools = opts.tools ?? [];
  await emit(page, [{ type: "thought", subject: "Reading the note", text: "Looking at the rudder stock section." }], idx);
  for (const t of tools) await emit(page, [{ type: "tool_start", id: t.id, name: t.name, arguments: t.arguments }], idx);
  for (const t of tools) await emit(page, [{ type: "tool_end", id: t.id, name: t.name, ok: t.ok ?? true }], idx);
  await emit(page, [{ type: "text_delta", delta: opts.text }], idx);
  await emit(
    page,
    [
      {
        type: "done",
        response: { reply: opts.text, proposed_edits: opts.edits ?? [], written_paths: opts.written ?? [], tool_calls: tools.map((t) => ({ name: t.name, arguments: t.arguments, ok: t.ok ?? true })) },
      },
    ],
    idx,
  );
  await finish(page, idx);
}

/** Boots the app (Mock + chat routes + the page-side stream), then opens the Co-Pilot tab. */
export async function bootChat(page: Page, chat = new ChatState(), mock = new Mock(), opts: { open?: boolean } = {}) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mockApi(page, mock);
  await mockChat(page, mock, chat);
  await installStream(page);
  await page.goto("/m/");
  await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
  if (opts.open !== false) await openCopilot(page);
  return { mock, chat, errors };
}

export async function openCopilot(page: Page) {
  await nav(page).getByRole("button", { name: "Co-Pilot" }).click();
  await expect(page.getByTestId("copilot-tab")).toBeVisible();
}

export const composer = (page: Page) => page.getByRole("textbox", { name: "Message Co-Pilot" });
export const sendButton = (page: Page) => page.getByRole("button", { name: "Send" });

/** Types a message and sends it. */
export async function ask(page: Page, text: string) {
  await composer(page).fill(text);
  await sendButton(page).click();
}
