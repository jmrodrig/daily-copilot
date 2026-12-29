import type { Page, Route } from "@playwright/test";

import { handleTaskApi, TaskState } from "./taskRoutes";

/** A fake backend: the routes the companion calls, over an in-memory set of notes. */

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
    return String(n?.frontmatter.title ?? path.split("/").pop()!.replace(/\.md$/, ""));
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
      .map(([path, n]) => ({ path, title: this.title(path), state: n.frontmatter.state ?? "published", tags: n.frontmatter.tags ?? [], modified: n.modified }))
      .sort((a, b) => (a.modified < b.modified ? 1 : -1));
  }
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
      const b = body as { path: string; title?: string };
      const path = b.path.endsWith(".md") ? b.path : `${b.path}.md`;
      if (mock.notes[path]) return json(route, { detail: `${path} already exists` }, 409);
      mock.notes[path] = { frontmatter: { title: b.title ?? path, state: "draft", created: "2026-12-28" }, content: "", modified: new Date().toISOString() };
      return json(route, { path, frontmatter: mock.notes[path].frontmatter, content: "" }, 201);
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
