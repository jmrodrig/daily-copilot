import type { Page, Route } from "@playwright/test";

import { handleTaskApi, TaskState } from "./taskRoutes";

/** A fake backend: the routes the companion calls, over an in-memory set of notes. */

/** A multipart form's text field (the browser sends FormData as multipart; the mock only needs its plain fields). */
export const formField = (body: string, name: string): string | null => new RegExp(`name="${name}"\\r?\\n\\r?\\n([^\\r\\n]*)`).exec(body)?.[1] ?? null;

export const VOICE_PARTICIPANTS = [
  { speaker_id: "Participant 1", display_name: "Participant 1", is_tagged: false, email: "", cluster_id: 0, audio_stem: "rec_1", snippet_url: "/api/voice/snippets/rec_1_0.wav", sample_text: "We should check the hull framing before the survey." },
  { speaker_id: "Participant 2", display_name: "Ana Marques", is_tagged: true, email: "ana@example.com", cluster_id: 1, audio_stem: "rec_1", snippet_url: "/api/voice/snippets/rec_1_1.wav", sample_text: "Agreed, stability first." },
];
export const VOICE_DIALOGUE = "[00:00 - 00:09] **Participant 1:** We should check the hull framing before the survey.\n\n[00:09 - 00:15] **Ana Marques:** Agreed, stability first.";

export type MockNote = { frontmatter: Record<string, unknown>; content: string; modified: string };
export type Req = { method: string; url: string; body?: unknown };

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

export const WHITEBOARD = '{"grid":true,"elements":[{"id":"a","type":"rect"},{"id":"b","type":"rect"}],"markup":{"strokes":[],"comments":[]}}';
export const SPREADSHEET = '{"src":"/api/notes/image/budget.xlsx?space_id=1","sheet":"Costs","displayArea":"A1:E8","title":"Budget.xlsx"}';
export const PDF = '{"src":"/api/notes/image/Spec.pdf?space_id=1","title":"Class rules extract.pdf","height":640}';
export const LISTEN = '{"id":"lw_3f9a12","status":"completed","duration":48.5,"audio_file":"voice_1.wav","dialogue":"hello \\u0060x\\u0060"}';
export const ILLUSTRATION = '{"version":1,"title":"Rudder stock section","nodes":[{"id":"n1"}]}';

export const RUDDER = `Rudder stock scantlings follow the **class rules**, with <span style="color: #ef6461">the red cells</span> still open.

## Checks

- [x] Verify the stock diameter
- [ ] Review with class surveyor

Lightship displacement $M_L = 6500$ kg and the righting moment:

$$
RM = \\Delta \\cdot GZ
$$

| Item | Mass kg | Lever m | Moment kNm | Notes | Reviewer |
| --- | --- | --- | --- | --- | --- |
| Hull | 1200 | 3.2 | 3840 | Aluminium plating, stiffeners at 400 | AM |
| Rudder | 310 | 5.8 | 1798 | Spade type, balanced | JR |
| Skeg | 95 | 4.4 | 418 | Fabricated | AM |

![Rudder section](/api/notes/image/rudder.svg?space_id=1)

Drawings live on \`Y:\\Projects\\C7801\\Drawings\` and in [Drawings folder](Y:\\Projects\\C7801\\Drawings), the spec is at \\\\\\\\fileserver\\\\share\\\\c7801\\\\spec.pdf, mirrored at file:///Y:/Projects/C7801/spec.pdf.

See [Order the steel](/tasks/backlog?taskId=12 "ref:task") and [Stability booklet](/note?space=1&path=C7801%2FDesign%2FStability%20booklet.md "ref:note") and [Supplier](https://example.com/steel "ref:url").

\`\`\`whiteboard
${WHITEBOARD}
\`\`\`

\`\`\`spreadsheet
${SPREADSHEET}
\`\`\`

\`\`\`pdf
${PDF}
\`\`\`

\`\`\`listen
${LISTEN}
\`\`\`

\`\`\`illustration
${ILLUSTRATION}
\`\`\`

Closing paragraph after the widgets.
`;

export function seedNotes(): Record<string, MockNote> {
  return {
    "C7801/Design/Stability booklet.md": { frontmatter: { title: "Stability booklet — freeboard check", state: "draft", tags: ["c7801", "stability"] }, content: "Freeboard check, **draft**.\n", modified: hoursAgo(1) },
    "C7801/Design/Rudder stock scantlings.md": { frontmatter: { title: "Rudder stock scantlings", state: "published", tags: ["c7801", "structure"] }, content: RUDDER, modified: hoursAgo(5) },
    "C7801/Notes-in/Capture_20261101.md": { frontmatter: { title: "Capture 1 Nov", state: "draft", tags: ["inbox"] }, content: "Call the yard about the keel plates.\n", modified: hoursAgo(30) },
    "C7801/Meetings/Weekly sync.md": { frontmatter: { title: "Weekly sync", state: "published", tags: ["c7801", "meeting"] }, content: "Agenda\n", modified: hoursAgo(80) },
    "R5301/Brief.md": { frontmatter: { title: "R5301 brief", state: "published", tags: ["r5301"] }, content: "Brief.\n", modified: hoursAgo(200) },
    "Inbox/Loose thought.md": { frontmatter: { title: "Loose thought", state: "draft" }, content: "Maybe use a different alloy.\n", modified: hoursAgo(0.2) },
  };
}

export type PreviewItem = { kind: "heading" | "text" | "check" | "bullet" | "image" | "widget"; text?: string; checked?: boolean; src?: string; alt?: string };

const clean = (t: string) =>
  t
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/(\*\*|__|~~|`|\*)/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** As backend spaces.note_preview: an in-order snapshot (no image hoisting; one /api/notes/image/ image at most; widgets as labels). */
export function preview(content: string, title = "", maxItems = 6, maxChars = 300): PreviewItem[] {
  const out: PreviewItem[] = [];
  let chars = 0;
  let images = 0;
  let fence: { mark: string; kind: string; body: string[] } | null = null;
  let first = true;
  for (const raw of content.split("\n")) {
    if (out.length >= maxItems || chars >= maxChars) break;
    const f = /^ {0,3}(`{3,}|~{3,})\s*(\w*)/.exec(raw);
    if (fence) {
      if (f && f[1][0] === fence.mark[0]) {
        const kind = fence.kind;
        if (["whiteboard", "spreadsheet", "pdf", "illustration", "listen"].includes(kind)) {
          let label = kind === "listen" ? "Meeting recording" : kind[0].toUpperCase() + kind.slice(1);
          try {
            const t = JSON.parse(fence.body.join("\n")).title;
            if (kind !== "listen" && typeof t === "string" && t) label = t;
          } catch {
            /* the generic label stays */
          }
          out.push({ kind: "widget", text: label });
          chars += label.length;
        }
        fence = null;
      } else fence.body.push(raw);
      continue;
    }
    if (f) {
      fence = { mark: f[1], kind: f[2], body: [] };
      continue;
    }
    const line = raw.trim();
    if (!line) continue;
    const img = /!\[([^\]]*)\]\(([^)\s]+)\)/.exec(line);
    if (img) {
      if (img[2].startsWith("/api/notes/image/") && images === 0) {
        images++;
        out.push({ kind: "image", src: img[2], alt: img[1] });
        chars += 100;
      }
      first = false;
      continue;
    }
    const chk = /^[-*+]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    const bul = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line);
    const head = /^#{1,6}\s+(.+)$/.exec(line);
    if (head) {
      const t = clean(head[1]);
      if (first && t.toLowerCase() === title.toLowerCase()) {
        first = false;
        continue;
      }
      out.push({ kind: "heading", text: t });
      chars += t.length;
    } else if (chk) {
      const t = clean(chk[2]);
      out.push({ kind: "check", text: t, checked: chk[1].toLowerCase() === "x" });
      chars += t.length;
    } else if (bul) {
      const t = clean(bul[1]);
      out.push({ kind: "bullet", text: t });
      chars += t.length;
    } else if (/^\|?\s*:?-{3,}/.test(line) || line === "$$") {
      continue;
    } else {
      const t = clean(line).slice(0, Math.max(0, maxChars - chars));
      if (t) out.push({ kind: "text", text: t });
      chars += t.length;
    }
    first = false;
  }
  return out;
}

const FENCE = "```";

/** Extra notes for the Cards tests: (a) text-only, (b) checklist + prose, (c) image first, (d) buried image, (e) completed meeting, (f) whiteboard. */
export function cardNotes(): Record<string, MockNote> {
  return {
    "Inbox/Card text only.md": { frontmatter: { title: "Card text only", state: "published", tags: ["quick"] }, content: "Order extra gaskets for the pump overhaul before the Friday yard call.\n", modified: hoursAgo(0.1) },
    "Inbox/Card checklist.md": { frontmatter: { title: "Card checklist", state: "draft", tags: ["a", "b", "c", "d", "e"] }, content: "Before the survey:\n\n- [x] Book the crane\n- [ ] Print the drawings\n- [ ] Confirm the surveyor\n", modified: hoursAgo(0.3) },
    "Inbox/Card image first.md": { frontmatter: { title: "Card image first", state: "published" }, content: "![Rudder section](/api/notes/image/rudder.svg?space_id=1)\n\nSection A-A looks right.\n", modified: hoursAgo(0.4) },
    "Inbox/Card buried image.md": { frontmatter: { title: "Card buried image", state: "published" }, content: "First paragraph of prose that comes before any picture.\n\nSecond paragraph about framing.\n\n![Buried](/api/notes/image/rudder.svg?space_id=1)\n", modified: hoursAgo(0.5) },
    "Inbox/Card meeting.md": { frontmatter: { title: "Card meeting", state: "published", tags: ["meeting"] }, content: `Action: send the stability booklet.\n\n${FENCE}listen\n${LISTEN}\n${FENCE}\n`, modified: hoursAgo(0.6) },
    "Inbox/Card whiteboard.md": { frontmatter: { title: "Card whiteboard", state: "published" }, content: `${FENCE}whiteboard\n${WHITEBOARD}\n${FENCE}\n`, modified: hoursAgo(0.7) },
  };
}

export const PROJECTS = [
  { id: 1, code: "C7801", name: "Corvette 78", color: "#6CB6EA", folder_path: "C7801" },
  { id: 2, code: "R5301", name: "Refit 53", color: "#B7A3F2", folder_path: "R5301" },
];

type FolderOut = { name: string; path: string; is_project: boolean; is_reference: boolean; project_id: number | null; folders: FolderOut[]; notes: { path: string; title: string; state: string }[] };

export class Mock {
  notes = seedNotes();
  emptyFolders = new Set<string>(["Inbox", "R5301/Notes-in"]);
  requests: Req[] = [];
  puts: Record<string, unknown>[] = [];
  healthy = true;
  failTasks = false;
  /** POST /api/voice/transcribe: the title the backend "generates" (null: too short to name), and what was uploaded. */
  voiceTitle: string | null = "Hull framing and stability review";
  transcribed: { noteField: string | null; widgetId: string | null; autoTitle: string | null; noteContentAtUpload: string | null }[] = [];
  /** POST /api/notes/suggest-title: the title the backend "suggests" (null: nothing to name), the delay, and what it was sent. */
  suggestedTitle: string | null = "Shelf and rack dimensions";
  suggestTitleDelay = 0;
  titleSuggestions: { content: string }[] = [];
  /** POST /api/voice/transcribe-chunk: the segments each successive chunk returns (then empty), a failure switch, a delay (ms), and what was sent. */
  liveChunks: { start: number; end: number; text: string }[][] = [];
  liveChunkFail = false;
  /** POST /api/voice/transcribe (the full recording): delay (ms) and failures (the next N calls). */
  voiceDelay = 0;
  voiceFail = 0;
  liveChunkDelay = 0;
  liveChunkRequests: { offsetSeconds: number; previousText: string; bytes: number }[] = [];
  voiceTags: { kind: "tag" | "untag"; body: Record<string, unknown> }[] = [];
  recentDelay = 0;
  /** GET /api/notes/references, by note path. */
  references: Record<string, { path: string; title: string; state: string; direction: "incoming" | "outgoing" | "both" }[]> = {
    "C7801/Design/Rudder stock scantlings.md": [
      { path: "C7801/Meetings/Weekly sync.md", title: "Weekly sync", state: "published", direction: "incoming" },
      { path: "R5301/Brief.md", title: "R5301 brief", state: "published", direction: "outgoing" },
    ],
  };
  /** GET /api/chat/history?note_path=, by note path. */
  chats: Record<string, { id: string; title: string; updatedAt: number; entries: unknown[] }[]> = {
    "C7801/Design/Rudder stock scantlings.md": [{ id: "th1", title: "Check rudder scantlings vs class rules", updatedAt: Date.now() - 3 * 3_600_000, entries: [1, 2, 3, 4] }],
  };
  /** Tasks, views, people and links (see taskRoutes.ts). */
  state = new TaskState();
  get spaces() {
    return this.state.spaces;
  }
  templates = [
    { path: "Meeting.md", title: "Meeting", state: "published" },
    { path: "Design review.md", title: "Design review", state: "published" },
  ];

  title(path: string) {
    const n = this.notes[path];
    const stem = path.split("/").pop()!.replace(/\.md$/, "");
    if (n?.frontmatter.title) return String(n.frontmatter.title);
    // As backend spaces.note_title: fenced blocks (```listen, ```whiteboard ...) never become the title.
    let fence: string | null = null;
    for (const raw of String(n?.content ?? "").split(String.fromCharCode(10))) {
      const m = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
      if (fence) {
        if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
        continue;
      }
      if (m) {
        fence = m[1];
        continue;
      }
      if (raw.trim()) return raw.trim().replace(/^#+\s*/, "") || stem;
    }
    return stem;
  }

  tree(): FolderOut {
    const root: FolderOut = { name: "", path: "", is_project: false, is_reference: false, project_id: null, folders: [], notes: [] };
    const ensure = (path: string): FolderOut => {
      let node = root;
      let acc = "";
      for (const part of path.split("/").filter(Boolean)) {
        acc = acc ? `${acc}/${part}` : part;
        let next = node.folders.find((f) => f.name === part);
        if (!next) {
          const project = PROJECTS.find((p) => p.folder_path === acc);
          next = { name: part, path: acc, is_project: !!project, is_reference: false, project_id: project?.id ?? null, folders: [], notes: [] };
          node.folders.push(next);
        }
        node = next;
      }
      return node;
    };
    for (const f of [...this.emptyFolders]) ensure(f);
    for (const path of Object.keys(this.notes)) {
      const dir = path.split("/").slice(0, -1).join("/");
      ensure(dir).notes.push({ path, title: this.title(path), state: String(this.notes[path].frontmatter.state ?? "published") });
    }
    // As the backend lists them: folders and notes by name.
    const sort = (f: FolderOut) => {
      f.folders.sort((a, b) => a.name.localeCompare(b.name));
      f.notes.sort((a, b) => a.title.localeCompare(b.title));
      f.folders.forEach(sort);
    };
    sort(root);
    return root;
  }

  recent() {
    return Object.entries(this.notes)
      .map(([path, n]) => ({ path, title: this.title(path), state: n.frontmatter.state ?? "published", tags: n.frontmatter.tags ?? [], modified: n.modified, preview: preview(n.content, this.title(path)) }))
      .sort((a, b) => (a.modified < b.modified ? 1 : -1));
  }
}

/** A real, valid silent 8-bit mono 8 kHz PCM WAV, so <audio> loads and plays in Chromium. */
function silentWav(seconds: number): Buffer {
  const rate = 8000;
  const n = rate * seconds;
  const b = Buffer.alloc(44 + n, 128);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate, 28);
  b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34);
  b.write("data", 36);
  b.writeUInt32LE(n, 40);
  return b;
}

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const IMAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500"><rect width="800" height="500" fill="#16212a"/><g fill="none" stroke="#6cb6ea" stroke-width="4"><path d="M120 400 L400 80 L680 400 Z"/><circle cx="400" cy="300" r="70"/></g><text x="400" y="460" fill="#97a5ae" font-family="monospace" font-size="26" text-anchor="middle">rudder section A-A</text></svg>`;

/** Installs the mocked API on the page. Returns the mock so a test can read what was requested and change what's served. */
export async function mockApi(page: Page, mock = new Mock()): Promise<Mock> {
  await page.route("**/health", (route) => (mock.healthy ? json(route, { status: "ok" }) : route.abort("connectionrefused")));
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const method = req.method();
    let body: unknown;
    try {
      body = req.postDataJSON();
    } catch {
      body = undefined;
    }
    mock.requests.push({ method, url: p + url.search, body });
    const q = url.searchParams;

    if (!mock.healthy) return route.abort("connectionrefused");
    if (p === "/api/tasks" && method === "GET" && mock.failTasks) return json(route, { detail: "boom" }, 500);
    if (await handleTaskApi(mock.state, route, p, method, q, body, json)) return;
    if (p === "/api/notes/references") {
      const path = q.get("path") ?? "";
      return json(route, { path, linked_notes: mock.references[path] ?? [] });
    }
    if (p === "/api/chat/history" && method === "GET") return json(route, { space_id: 1, threads: mock.chats[q.get("note_path") ?? ""] ?? [], active_id: null });
    if (p === "/api/projects") return json(route, PROJECTS);
    if (p === "/api/tree") return json(route, { space_id: Number(q.get("space_id")), content: mock.tree(), templates: mock.templates });
    if (p === "/api/notes/recent") {
      if (mock.recentDelay) await new Promise((r) => setTimeout(r, mock.recentDelay));
      return json(route, mock.recent());
    }
    if (/\/api\/spaces\/\d+\/tags/.test(p)) return json(route, ["c7801", "inbox", "meeting", "r5301", "stability", "structure"]);
    if (p === "/api/notes/file" && method === "GET") {
      const path = q.get("path")!;
      const n = mock.notes[path];
      return n ? json(route, { path, frontmatter: n.frontmatter, content: n.content }) : json(route, { detail: `No note at ${path}` }, 404);
    }
    if (p === "/api/notes/file" && method === "PUT") {
      const b = body as Record<string, unknown>;
      mock.puts.push(b);
      let path = String(b.path);
      const n = mock.notes[path];
      if (!n) return json(route, { detail: "No note" }, 404);
      if (typeof b.title === "string") {
        const dir = path.split("/").slice(0, -1).join("/");
        const target = `${dir}/${b.title.replace(/[<>:"/\\|?*]/g, "-")}.md`;
        if (target.toLowerCase() !== path.toLowerCase()) {
          if (mock.notes[target]) return json(route, { detail: `A note named '${b.title}' already exists in this folder. Please choose a different name.` }, 409);
          mock.notes[target] = n;
          delete mock.notes[path];
          path = target;
        }
        n.frontmatter.title = b.title;
      }
      if (b.state) n.frontmatter.state = b.state;
      if (Array.isArray(b.tags)) n.frontmatter.tags = b.tags;
      if (typeof b.content === "string") n.content = b.content;
      n.modified = new Date().toISOString();
      return json(route, { path, frontmatter: n.frontmatter, content: n.content });
    }
    if (p === "/api/notes" && method === "POST") {
      const b = body as { path: string; title?: string; content?: string; tags?: string[]; unique?: boolean };
      let path = b.path.endsWith(".md") ? b.path : `${b.path}.md`;
      if (mock.notes[path] && !b.unique) return json(route, { detail: `${path} already exists` }, 409);
      for (let n = 2; mock.notes[path]; n++) path = `${b.path.replace(/\.md$/, "")}_${n}.md`;
      mock.notes[path] = {
        frontmatter: { ...(b.title ? { title: b.title } : {}), state: "draft", created: "2026-12-28", ...(b.tags?.length ? { tags: b.tags } : {}) },
        content: b.content ?? "",
        modified: new Date().toISOString(),
      };
      return json(route, { path, frontmatter: mock.notes[path].frontmatter, content: mock.notes[path].content }, 201);
    }
    if (p === "/api/notes/suggest-title" && method === "POST") {
      const content = String((body as { content?: string }).content ?? "");
      mock.titleSuggestions.push({ content });
      if (mock.suggestTitleDelay) await new Promise((r) => setTimeout(r, mock.suggestTitleDelay));
      const prose = content.replace(/```(?!listen)[\s\S]*?```/g, " ").replace(/```listen[\s\S]*?```/g, "  transcript words from the recording ").replace(/\s+/g, " ").trim();
      return json(route, { title: prose.length >= 15 && prose.split(" ").length >= 3 ? mock.suggestedTitle : null });
    }
    if (p === "/api/voice/transcribe-chunk" && method === "POST") {
      const raw = req.postData() ?? "";
      mock.liveChunkRequests.push({ offsetSeconds: Number(formField(raw, "offset_seconds") ?? "0"), previousText: formField(raw, "previous_text") ?? "", bytes: req.postDataBuffer()?.length ?? 0 });
      if (mock.liveChunkDelay) await new Promise((r) => setTimeout(r, mock.liveChunkDelay));
      if (mock.liveChunkFail) return json(route, { detail: "chunk boom" }, 503);
      const segments = mock.liveChunks.shift() ?? [];
      return json(route, { segments, text: segments.map((s) => s.text).join(" ") });
    }
    if (p === "/api/voice/transcribe" && method === "POST") {
      const raw = req.postData() ?? "";
      const notePath = formField(raw, "note_path");
      const widgetId = formField(raw, "widget_id");
      const autoTitle = formField(raw, "auto_title");
      if (mock.voiceDelay) await new Promise((r) => setTimeout(r, mock.voiceDelay));
      if (mock.voiceFail > 0) {
        mock.voiceFail--;
        return json(route, { detail: "transcription boom" }, 500);
      }
      mock.transcribed.push({ noteField: notePath, widgetId, autoTitle, noteContentAtUpload: notePath ? (mock.notes[notePath]?.content ?? null) : null });
      const block = { id: widgetId, status: "completed", source: "mic", recorded_at: "2026-12-29T10:00:00", duration: 15, audio_file: "rec_1.webm", audio_url: "/api/voice/audio/rec_1.webm", participants: VOICE_PARTICIPANTS, dialogue: VOICE_DIALOGUE, full_text: "We should check the hull framing before the survey. Agreed, stability first." };
      let finalPath = notePath;
      let finalTitle: string | null = null;
      const note = notePath ? mock.notes[notePath] : undefined;
      if (note && notePath) {
        note.content = note.content.replace(new RegExp("```listen\\n[^\\n]*\\n```"), "```listen\n" + JSON.stringify(block) + "\n```");
        if (autoTitle === "true" && mock.voiceTitle) {
          finalTitle = mock.voiceTitle;
          finalPath = `${notePath.split("/").slice(0, -1).join("/")}/${finalTitle}.md`;
          mock.notes[finalPath] = note;
          delete mock.notes[notePath];
          note.frontmatter.title = finalTitle;
        }
      }
      return json(route, { ...block, note_updated: !!note, note_path: finalPath, note_title: finalTitle });
    }
    if ((p === "/api/voice/tag-participant" || p === "/api/voice/untag-participant") && method === "POST") {
      const b = body as { speaker_id: string; alias?: string; block: { participants: typeof VOICE_PARTICIPANTS } };
      const tag = p.includes("untag") ? "untag" : "tag";
      mock.voiceTags.push({ kind: tag, body: b });
      const participants = b.block.participants.map((x) => (x.speaker_id === b.speaker_id ? (tag === "tag" ? { ...x, display_name: b.alias!, is_tagged: true } : { ...x, display_name: x.speaker_id, is_tagged: false }) : x));
      return json(route, { block: { ...b.block, participants }, note_updated: true, has_untagged: participants.some((x) => !x.is_tagged), contact: {} });
    }
    if (p.startsWith("/api/voice/audio/") || p.startsWith("/api/voice/snippets/")) {
      // Honour Range requests like the real FileResponse, so Chromium can seek.
      const wav = silentWav(15);
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers()["range"] ?? "");
      const headers = { "Accept-Ranges": "bytes" };
      if (!m) return route.fulfill({ status: 200, contentType: "audio/wav", headers, body: wav });
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), wav.length - 1) : wav.length - 1;
      return route.fulfill({ status: 206, contentType: "audio/wav", headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${wav.length}` }, body: wav.subarray(start, end + 1) });
    }
    if (p === "/api/folders" && method === "POST") {
      mock.emptyFolders.add((body as { path: string }).path);
      return json(route, { name: "x", path: (body as { path: string }).path, folders: [], notes: [] }, 201);
    }
    if (p === "/api/content/rename") {
      const b = body as { path: string; name: string };
      const dir = b.path.split("/").slice(0, -1).join("/");
      if (mock.notes[b.path]) {
        const target = `${dir}/${b.name}.md`;
        mock.notes[target] = mock.notes[b.path];
        mock.notes[target].frontmatter.title = b.name;
        delete mock.notes[b.path];
        return json(route, { kind: "note", path: target });
      }
      return json(route, { kind: "folder", path: b.path });
    }
    if (p === "/api/content/duplicate") {
      const b = body as { path: string };
      const target = b.path.replace(/\.md$/, " (copy).md");
      mock.notes[target] = { ...mock.notes[b.path], frontmatter: { ...mock.notes[b.path].frontmatter, title: `${mock.title(b.path)} (copy)` } };
      return json(route, { kind: "note", path: target }, 201);
    }
    if (p === "/api/content/move") {
      const b = body as { path: string; destination: string };
      const name = b.path.split("/").pop()!;
      const target = b.destination ? `${b.destination}/${name}` : name;
      if (mock.notes[b.path]) {
        mock.notes[target] = mock.notes[b.path];
        delete mock.notes[b.path];
      }
      return json(route, { kind: "note", path: target });
    }
    if (p === "/api/content" && method === "DELETE") {
      const path = q.get("path")!;
      for (const k of Object.keys(mock.notes)) if (k === path || k.startsWith(`${path}/`)) delete mock.notes[k];
      return route.fulfill({ status: 204 });
    }
    if (p.startsWith("/api/notes/image/")) return route.fulfill({ status: 200, contentType: "image/svg+xml", body: IMAGE_SVG });
    if (p === "/api/notes/image" && method === "POST") return json(route, { url: "/api/notes/image/uploaded.svg?space_id=1" });
    if (p === "/api/url-metadata") return json(route, { title: "Steel supplier — plates" });
    return json(route, { detail: `unmocked ${method} ${p}` }, 404);
  });
  return mock;
}

/** Local-file calls the companion must never make. */
export const localFileCalls = (mock: Mock) => mock.requests.filter((r) => r.url.includes("/api/local-files"));
