import { expect, test, type Page, type Request } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Technical SVG Illustrations E2E QA suite (Phase 20 + Refinements a–e).
 * Covers:
 * 1 & 2. Chat ```illustration rendering (full header/footer visible by default), controls, invalid fallback,
 *        and Markup & Revise fullscreen auto-send with world coordinates.
 * 3. Whiteboard selection scope (a), magic-wand "Send to assistant" dropdown + SpacePreferences whiteboard
 *    allocation (b), slash menu dismissal on staged command, clean edge-to-edge pinned vector without title/units bar (c).
 * 4. Note ```illustration clean default presentation with hover controls (c), chat-only source with no slash/toolbar
 *    button (d), width snap & bottom height resize handles persisted through publish/reload (e), and WidgetRemovalGuard.
 *
 * Captures visual QA screenshots in `desktop/screenshots/`.
 */

const BASE_URL = process.env.BASE_URL ?? "http://localhost:5173";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOTS_DIR = path.resolve(__dirname, "../screenshots");

const SEEDED_PROMPTS = [
  {
    id: 1,
    space_id: 1,
    command: "/prep",
    description: "Draft a meeting prep brief",
    instruction: "Prepare a concise meeting brief.",
    whiteboard: false,
  },
  {
    id: 2,
    space_id: 1,
    command: "/illustration",
    description: "Create a clean, simple conceptual SVG illustration",
    instruction: "Create a clean conceptual SVG illustration without CAD dimensions.",
    whiteboard: true,
  },
  {
    id: 3,
    space_id: 1,
    command: "/technical-illustration",
    description: "Create a detailed, dimensioned technical engineering SVG illustration",
    instruction: "Create a detailed dimensioned engineering SVG illustration.",
    whiteboard: true,
  },
];

const BEAM_SCENE = {
  id: "beam-4m",
  title: "Simply Supported Steel Beam",
  subtitle: "4.0 m span · 12 kN point load at x = 1.5 m",
  units: "m",
  aspect: "free",
  grid: true,
  exaggeration: { defaultFactor: 45, pivot: [0, 0], label: "Deflection" },
  shapes: [
    {
      id: "beam-body",
      kind: "rect",
      x: 0,
      y: -0.09,
      width: 4,
      height: 0.18,
      role: "section",
      hatch: "steel",
      label: "IPE 200",
      tooltip: "S355 Steel",
    },
    {
      id: "elastic-curve",
      kind: "spline",
      points: [
        [0, 0],
        [0.75, 0],
        [1.5, 0],
        [2.75, 0],
        [4, 0],
      ],
      exaggeratedPoints: [
        [0, 0],
        [0.75, -0.0042],
        [1.5, -0.0064],
        [2.75, -0.004],
        [4, 0],
      ],
      role: "primary",
      tooltip: "Peak deflection 6.4 mm",
    },
  ],
  markers: [
    { id: "A", glyph: "pin", at: [0, -0.09], label: "Pin A", anchor: "bottom", priority: 10, meta: { Ry: "7.5 kN" } },
    { id: "B", glyph: "roller", at: [4, -0.09], label: "Roller B", anchor: "bottom", priority: 10, meta: { Ry: "4.5 kN" } },
  ],
  vectors: [
    { id: "P", origin: [1.5, 0.72], delta: [0, -0.6], role: "force", label: "P = 12 kN" },
    { id: "RA", origin: [0, -0.75], delta: [0, 0.5], role: "reaction", label: "RA = 7.5 kN" },
    { id: "RB", origin: [4, -0.62], delta: [0, 0.37], role: "reaction", label: "RB = 4.5 kN" },
    { id: "M", origin: [1.5, 0], role: "moment", radius: 0.25, ccw: false, label: "11.25 kNm" },
  ],
  dimensions: [
    { id: "L", kind: "linear", from: [0, -0.09], to: [4, -0.09], offsetPx: -54, label: "4.00 m" },
    { id: "a", kind: "linear", from: [0, 0.09], to: [1.5, 0.09], offsetPx: 30, label: "1.50 m" },
  ],
  readouts: [
    { label: "RA", value: "7.50 kN", tone: "info" },
    { label: "RB", value: "4.50 kN", tone: "info" },
    { label: "Mmax", value: "11.25 kNm", tone: "accent" },
  ],
};

const REVISED_BEAM_SCENE = {
  ...BEAM_SCENE,
  subtitle: "Revised: 12 kN load moved to x = 2.5 m + 3 kN/m UDL",
  vectors: [
    { id: "P", origin: [2.5, 0.78], delta: [0, -0.66], role: "force", label: "P = 12 kN" },
    {
      id: "q",
      origin: [0, 0.45],
      delta: [0, -0.34],
      role: "force",
      label: "q = 3 kN/m",
      distributed: { toOrigin: [4, 0.45], toDelta: [0, -0.34], count: 7 },
    },
    { id: "RA", origin: [0, -0.78], delta: [0, 0.54], role: "reaction", label: "RA = 10.5 kN" },
    { id: "RB", origin: [4, -0.82], delta: [0, 0.58], role: "reaction", label: "RB = 13.5 kN" },
  ],
  readouts: [
    { label: "RA", value: "10.50 kN", tone: "info" },
    { label: "RB", value: "13.50 kN", tone: "info" },
    { label: "Mmax", value: "17.25 kNm", tone: "accent" },
  ],
};

const BRACKET_SCENE = {
  id: "bracket-600",
  title: "Aluminum Mounting Bracket",
  subtitle: "600 × 120 mm · 2× M12 clearance holes · 5083-H116",
  units: "mm",
  aspect: "isotropic",
  grid: true,
  bounds: { x: [-40, 660], y: [-50, 175] },
  shapes: [
    { id: "plate", kind: "rect", x: 0, y: 0, width: 600, height: 120, rx: 6, role: "section", hatch: "aluminum", label: "600×120 Plate" },
    { id: "hole-1", kind: "circle", cx: 60, cy: 60, r: 6.5, role: "primary", tooltip: "Ø13 mm clearance for M12" },
    { id: "hole-2", kind: "circle", cx: 540, cy: 60, r: 6.5, role: "primary", tooltip: "Ø13 mm clearance for M12" },
    { id: "fillet", kind: "arc", cx: 600, cy: 120, r: 22, startAngle: 180, endAngle: 270, role: "construction" },
    { id: "cl", kind: "polyline", points: [[-18, 60], [618, 60]], role: "hidden" },
  ],
  markers: [{ id: "w1", glyph: "weld", at: [300, 0], angle: 0, label: "6 mm fillet", anchor: "bottom" }],
  dimensions: [
    { id: "len", kind: "linear", from: [0, 0], to: [600, 0], offsetPx: -34, label: "600 mm" },
    { id: "h", kind: "linear", from: [600, 0], to: [600, 120], offsetPx: 32, label: "120 mm" },
    { id: "d1", kind: "diameter", from: [53.5, 60], to: [66.5, 60], center: [60, 60], label: "2× Ø13 (M12)" },
    { id: "r1", kind: "radius", from: [600, 120], to: [578, 120], center: [600, 120], label: "R22" },
  ],
  annotations: [{ id: "a1", at: [540, 66.5], text: "M12 ISO 4017", anchor: "top", leader: true }],
  readouts: [
    { label: "Alloy", value: "5083-H116", tone: "neutral" },
    { label: "Mass", value: "2.32 kg", tone: "info" },
  ],
};

const HYDROSTATIC_SCENE = {
  id: "midship-section",
  title: "C7801 Midship Hydrostatic Section",
  subtitle: "Upright condition · T = 0.90 m · Δ = 9.2 t",
  units: "m",
  aspect: "isotropic",
  grid: true,
  datums: [
    {
      id: "wl",
      orientation: "horizontal",
      value: 0.9,
      label: "DWL",
      style: "dashed",
      fillBelow: { color: "#3b82f6", opacityTop: 0.24, opacityBottom: 0.04 },
    },
    { id: "cl", orientation: "vertical", value: 0, label: "CL", style: "centerline" },
  ],
  shapes: [
    {
      id: "hull",
      kind: "spline",
      points: [
        [-2.4, 2.1],
        [-2.3, 0.85],
        [-1.6, 0.16],
        [0, 0],
        [1.6, 0.16],
        [2.3, 0.85],
        [2.4, 2.1],
      ],
      role: "primary",
      hatch: "composite",
      label: "FRP Hull Shell",
      tooltip: "Infused E-glass / vinylester laminate",
    },
    {
      id: "submerged",
      kind: "polygon",
      points: [
        [-2.32, 0.9],
        [-1.6, 0.16],
        [0, 0],
        [1.6, 0.16],
        [2.32, 0.9],
      ],
      role: "envelope",
      fill: "#3b82f6",
      hatch: "fluid",
    },
    {
      id: "deck-beam",
      kind: "polyline",
      points: [
        [-2.4, 2.1],
        [0, 2.22],
        [2.4, 2.1],
      ],
      role: "section",
      label: "Deck Camber",
    },
  ],
  markers: [
    { id: "G", glyph: "cg", at: [0, 1.24], label: "G (CG)", anchor: "right", priority: 10, meta: { KG: "1.24 m", Δ: "9.2 t" } },
    { id: "B", glyph: "cb", at: [0, 0.54], label: "B (CB)", anchor: "right", priority: 10, meta: { KB: "0.54 m" } },
    { id: "F", glyph: "cf", at: [0, 0.9], label: "F (CF)", anchor: "left", priority: 8 },
    { id: "cut", glyph: "section-cut", at: [-2.65, 1.05], angle: 90, label: "A-A" },
  ],
  vectors: [
    { id: "W", origin: [0, 1.24], delta: [0, -0.78], role: "force", label: "W = 90.3 kN" },
    { id: "Fb", origin: [0, 0.54], delta: [0, 0.78], role: "reaction", label: "Fb = ρg∇" },
  ],
  dimensions: [
    { id: "beam", kind: "linear", from: [-2.4, 2.1], to: [2.4, 2.1], offsetPx: 30, label: "B = 4.80 m" },
    { id: "draft", kind: "linear", from: [2.4, 0], to: [2.4, 0.9], offsetPx: 32, label: "T = 0.90 m" },
  ],
  readouts: [
    { label: "GM", value: "0.84 m", tone: "info" },
    { label: "T", value: "0.90 m", tone: "neutral" },
    { label: "Freeboard", value: "1.20 m", tone: "accent" },
  ],
};

function fenceIllustration(scene: unknown): string {
  return "```illustration\n" + JSON.stringify(scene, null, 2) + "\n```";
}

function pngDimensions(buf: Buffer): { width: number; height: number } | null {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const idx = buf.indexOf(sig);
  if (idx < 0 || idx + 24 > buf.length) return null;
  return { width: buf.readUInt32BE(idx + 16), height: buf.readUInt32BE(idx + 20) };
}

async function mockApp(page: Page) {
  await page.emulateMedia({ colorScheme: "dark" });
  const prompts = SEEDED_PROMPTS.map((p) => ({ ...p }));
  const promptSaves: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];

  await page.route("**/api/spaces*", (route) =>
    route.fulfill({
      json: [{ id: 1, name: "Naval Architecture", status_flow: null, custom_fields_schema: [], status_colors: {} }],
    }),
  );
  await page.route("**/api/tree*", (route) =>
    route.fulfill({
      json: [
        {
          name: "C7801",
          path: "C7801",
          is_project: true,
          color: "#6CB6EA",
          children: [
            { name: "Midship Section.md", path: "C7801/Midship Section.md", title: "Midship Section", state: "draft" },
            { name: "Bracket Sketch.md", path: "C7801/Bracket Sketch.md", title: "Bracket Sketch", state: "draft" },
          ],
        },
      ],
    }),
  );
  await page.route("**/api/projects*", (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/prompts(\/\d+)?(\?.*)?$/, (route) => {
    const req = route.request();
    const method = req.method();
    if (method === "GET") return route.fulfill({ json: prompts });
    if (method === "POST") {
      const body = req.postDataJSON() as Record<string, unknown>;
      promptSaves.push({ method, url: req.url(), body });
      const created = {
        id: prompts.length + 1,
        space_id: Number(body.space_id ?? 1),
        command: String(body.command ?? "/custom"),
        description: String(body.description ?? ""),
        instruction: String(body.instruction ?? ""),
        whiteboard: Boolean(body.whiteboard),
      };
      prompts.push(created);
      return route.fulfill({ status: 201, json: created });
    }
    if (method === "PUT") {
      const id = Number(/\/api\/prompts\/(\d+)/.exec(req.url())?.[1] ?? 0);
      const body = req.postDataJSON() as Record<string, unknown>;
      promptSaves.push({ method, url: req.url(), body });
      const idx = prompts.findIndex((p) => p.id === id);
      const updated = {
        id,
        space_id: Number(body.space_id ?? 1),
        command: String(body.command ?? ""),
        description: String(body.description ?? ""),
        instruction: String(body.instruction ?? ""),
        whiteboard: Boolean(body.whiteboard),
      };
      if (idx >= 0) prompts[idx] = updated;
      return route.fulfill({ json: updated });
    }
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/models*", (route) => route.fulfill({ json: ["gemini-4-neon", "claude-opus-5-5"] }));
  await page.route("**/health", (route) => route.fulfill({ json: { chat_model: "gemini-4-neon" } }));
  await page.route("**/api/tasks*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/views*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/notes/recent*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/chat/history*", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { space_id: 1, threads: [], active_id: null } })
      : route.fulfill({ json: route.request().postDataJSON() }),
  );

  return { prompts, promptSaves };
}

test("1 & 2. Chat illustration keeps full header & footer visible, controls, invalid fallback, and Markup & Revise", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApp(page);

  const uploadedFiles: { filename: string; contentType: string; size: number; isPng: boolean }[] = [];
  await page.route(
    (url) => url.pathname === "/api/notes/image",
    async (route) => {
      const body = route.request().postDataBuffer() ?? Buffer.alloc(0);
      const raw = body.toString("latin1");
      const filenameMatch = /filename="([^"]+)"/.exec(raw);
      const isPng = body.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      uploadedFiles.push({
        filename: filenameMatch?.[1] ?? "unknown.png",
        contentType: route.request().headers()["content-type"] ?? "",
        size: body.length,
        isPng,
      });
      return route.fulfill({
        json: { url: `/api/notes/image/markup-${uploadedFiles.length}.png?space_id=1` },
      });
    },
  );

  const streamPayloads: Array<{ messages: Array<{ role: string; content: string; attachments: Array<{ name: string; url: string }> }> }> = [];
  await page.route(
    (url) => url.pathname === "/api/chat/stream",
    async (route) => {
      const payload = route.request().postDataJSON();
      streamPayloads.push(payload);
      const turn = streamPayloads.length;
      const reply =
        turn === 1
          ? `Here is the 4 m simply supported steel beam schematic with reactions and bending moment:\n\n${fenceIllustration(BEAM_SCENE)}`
          : turn === 2
            ? `I applied your redline markup and pinned comment:\n\n${fenceIllustration(REVISED_BEAM_SCENE)}`
            : `Malformed scene test:\n\n\`\`\`illustration\n{"id": "broken", "title": "Bad", "shapes": [,}\n\`\`\``;
      const done = { type: "done", response: { reply, proposed_edits: [], written_paths: [], tool_calls: [] } };
      return route.fulfill({ status: 200, contentType: "application/x-ndjson", body: JSON.stringify(done) + "\n" });
    },
  );

  await page.goto(`${BASE_URL}/`);

  await page.evaluate(() => {
    localStorage.setItem("copilot.chatOpen", "true");
    localStorage.setItem("copilot.paneWidths", JSON.stringify({ left: 250, task: 400, chat: 560 }));
  });
  await page.reload();

  const input = page.getByRole("textbox", { name: "Ask a question" });
  await input.fill("Illustrate a 4 m simply supported steel beam with a 12 kN point load at x=1.5 m");
  await page.getByRole("button", { name: "Send" }).click();

  // Wait for the committed transcript entry (past LiveActivityCard's 400ms finished transition)
  await expect(page.getByRole("button", { name: "Copy" }).first()).toBeVisible({ timeout: 10_000 });
  const card = page.locator('[data-illustration-card="beam-4m"]').first();
  await expect(card).toBeVisible({ timeout: 10_000 });
  // (f) & (g): Chat cards keep controls bar visible, with NO header title/subtitle/units and NO footer legend/readouts
  await expect(card).toHaveAttribute("data-illustration-chrome", "visible");
  const cardHeader = card.locator("[data-illustration-header]");
  await expect(cardHeader).toBeVisible();
  await expect(cardHeader.getByRole("heading")).toHaveCount(0);
  await expect(cardHeader.getByText("Simply Supported Steel Beam")).toHaveCount(0);
  await expect(cardHeader.getByText(/4\.0 m span/)).toHaveCount(0);
  await expect(card.locator("[data-illustration-footer]")).toHaveCount(0);
  await expect(card.locator("svg.eng-stage-svg")).toBeVisible();
  await expect(card.locator('[data-layer="primary"]')).toBeVisible();
  await expect(card.locator('[data-layer="vectors"]')).toBeVisible();
  await expect(card.locator('[data-layer="dimensions"]')).toBeVisible();
  await expect(card.locator('[data-layer="markers"]')).toBeVisible();
  await expect(card.getByText("11.25 kNm").first()).toBeVisible();

  // (a) & (g): Fit to window replaces - 100% +; Markup & Insert are present in Chat
  await expect(cardHeader.getByRole("button", { name: "Zoom in" })).toHaveCount(0);
  await expect(cardHeader.getByRole("button", { name: "Zoom out" })).toHaveCount(0);
  await expect(cardHeader.getByRole("button", { name: "Fit to window" })).toBeVisible();
  await expect(cardHeader.getByRole("button", { name: "Insert" })).toBeVisible();
  await expect(cardHeader.getByRole("button", { name: "Markup & Revise" })).toBeVisible();

  // Interactive controls: Exaggeration toggle, Fit to window, Hover cursor world coordinates
  await card.getByRole("button", { name: "5×" }).click();
  await expect(card.getByText("Deflection 5×")).toBeVisible();
  await card.getByRole("button", { name: "Auto" }).click();
  await expect(card.getByText("Deflection 45×")).toBeVisible();
  await card.getByRole("button", { name: "Fit to window" }).click();

  const svgBox = await card.locator("svg.eng-stage-svg").boundingBox();
  expect(svgBox).not.toBeNull();
  await page.mouse.move(svgBox!.x + svgBox!.width * 0.45, svgBox!.y + svgBox!.height * 0.5);
  await expect(card.getByTestId("illustration-cursor-coords")).toBeVisible();

  // Screenshot: updated Chat illustration card (no header title/footer, Fit to window + Markup + Insert + Export)
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "phase-20-chat-illustration.png"), fullPage: false });

  // Open Markup & Revise fullscreen modal
  await card.getByRole("button", { name: "Markup & Revise" }).click();
  const modal = page.getByRole("dialog", { name: /Markup & Revise/ });
  await expect(modal).toBeVisible();

  // Draw a redline stroke across the illustration
  const stageBox = await modal.getByTestId("markup-modal-stage").boundingBox();
  expect(stageBox).not.toBeNull();
  await page.mouse.move(stageBox!.x + stageBox!.width * 0.35, stageBox!.y + stageBox!.height * 0.42);
  await page.mouse.down();
  await page.mouse.move(stageBox!.x + stageBox!.width * 0.62, stageBox!.y + stageBox!.height * 0.42, { steps: 10 });
  await page.mouse.up();
  await expect(modal.getByText("1 stroke")).toBeVisible();

  // Pin a comment with world-coordinate capture
  await modal.getByRole("button", { name: /^Comment:/ }).click();
  await page.mouse.click(stageBox!.x + stageBox!.width * 0.62, stageBox!.y + stageBox!.height * 0.38);
  await modal.getByRole("textbox", { name: "Comment" }).fill("Move 12 kN point load to x = 2.5 m and add 3 kN/m UDL");
  await modal.getByRole("button", { name: "Save" }).click();
  await expect(modal.getByText("1 comment")).toBeVisible();

  await modal.getByRole("textbox", { name: "Revision notes" }).fill("Update support reactions and Mmax readout");

  // Auto-send revision to Co-Pilot
  await modal.getByRole("button", { name: "Send revision to Co-pilot" }).click();
  await expect(modal).toHaveCount(0, { timeout: 10_000 });

  await expect.poll(() => streamPayloads.length, { timeout: 10_000 }).toBe(2);
  expect(uploadedFiles).toHaveLength(1);
  expect(uploadedFiles[0].isPng).toBe(true);
  expect(uploadedFiles[0].filename).toContain("beam-4m-markup.png");

  const revisionTurn = streamPayloads[1].messages[streamPayloads[1].messages.length - 1];
  expect(revisionTurn.attachments).toHaveLength(1);
  expect(revisionTurn.attachments[0].name).toBe("beam-4m-markup.png");
  expect(revisionTurn.content).toContain("Pinned comments (world coordinates in m):");
  expect(revisionTurn.content).toMatch(/1\.\s*\(-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?\)\s*m:\s*Move 12 kN point load/);
  expect(revisionTurn.content).toContain("Revision notes: Update support reactions and Mmax readout");

  await expect(page.getByText("q = 3 kN/m")).toBeVisible({ timeout: 10_000 });

  // Verify invalid JSON fallback + raw JSON toggle
  await input.fill("Give me a broken illustration");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("button", { name: "Copy" })).toHaveCount(3, { timeout: 10_000 });
  const fallback = page.getByTestId("illustration-invalid-fallback");
  await expect(fallback).toBeVisible({ timeout: 10_000 });
  await fallback.getByRole("button", { name: "Show raw JSON" }).click();
  await expect(fallback.locator("pre")).toContainText('"broken"');

  expect(errors).toEqual([]);
});

test("3. Whiteboard selection scope, magic-wand Send to assistant dropdown, clean pinned vector & SpacePreferences allocation", async ({ page }) => {
  const errors: string[] = [];
  const saves: Record<string, unknown>[] = [];
  const uploadedPngs: Array<{ width: number; height: number; filename: string }> = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  const { promptSaves } = await mockApp(page);

  await page.route(/\/api\/notes\/file(\?|$)/, async (route) => {
    const req: Request = route.request();
    if (req.method() === "GET") {
      return route.fulfill({
        json: {
          path: "C7801/Bracket Sketch.md",
          frontmatter: { title: "Bracket Sketch", state: "draft", type: "whiteboard" },
          content: JSON.stringify({ grid: true, elements: [], markup: { strokes: [], comments: [] } }),
        },
      });
    }
    const body = req.postDataJSON() as Record<string, unknown>;
    saves.push(body);
    return route.fulfill({
      json: {
        path: "C7801/Bracket Sketch.md",
        frontmatter: { title: "Bracket Sketch", state: "draft", type: "whiteboard" },
        content: body.content,
      },
    });
  });

  await page.route(
    (url) => url.pathname === "/api/notes/image",
    (route) => {
      const body = route.request().postDataBuffer() ?? Buffer.alloc(0);
      const raw = body.toString("latin1");
      const filename = /filename="([^"]+)"/.exec(raw)?.[1] ?? "unknown.png";
      const dims = pngDimensions(body);
      if (dims) uploadedPngs.push({ ...dims, filename });
      return route.fulfill({ json: { url: `/api/notes/image/whiteboard-sketch-${uploadedPngs.length}.png?space_id=1` } });
    },
  );
  await page.route(
    (url) => url.pathname === "/api/chat/stream",
    (route) => {
      const reply = `Refined 600 × 120 mm aluminum mounting bracket:\n\n${fenceIllustration(BRACKET_SCENE)}`;
      const done = { type: "done", response: { reply, proposed_edits: [], written_paths: [], tool_calls: [] } };
      return route.fulfill({ status: 200, contentType: "application/x-ndjson", body: JSON.stringify(done) + "\n" });
    },
  );

  // Start with chat collapsed so we verify Send to assistant auto-opens the chat drawer
  await page.goto(`${BASE_URL}/note?space=1&path=C7801/Bracket+Sketch.md`);
  await page.evaluate(() => {
    localStorage.setItem("copilot.chatOpen", "false");
    localStorage.setItem("copilot.paneWidths", JSON.stringify({ left: 230, task: 400, chat: 480 }));
  });
  await page.reload();

  const stage = page.locator("[data-whiteboard-stage]").first();
  await expect(stage).toBeVisible();
  const box = await stage.boundingBox();
  expect(box).not.toBeNull();

  // Draw two separate sketches: left bracket (small) and right bracket (far right)
  await page.getByRole("button", { name: /^Rectangle/ }).click();
  await page.mouse.move(box!.x + 110, box!.y + 150);
  await page.mouse.down();
  await page.mouse.move(box!.x + 260, box!.y + 230, { steps: 8 });
  await page.mouse.up();

  await page.mouse.move(box!.x + 620, box!.y + 150);
  await page.mouse.down();
  await page.mouse.move(box!.x + 780, box!.y + 260, { steps: 8 });
  await page.mouse.up();

  // 1) Nothing selected -> main toolbar "Send to assistant" sends the whole whiteboard
  const mainToolbar = page.getByRole("toolbar", { name: "Whiteboard tools" });
  await expect(mainToolbar.getByRole("button", { name: "Refine with Co-pilot" })).toHaveCount(0);
  await mainToolbar.getByRole("button", { name: "Send to assistant" }).click();

  const wholeMenu = page.getByRole("menu", { name: "Send whiteboard to assistant" });
  await expect(wholeMenu).toBeVisible();
  await expect(wholeMenu.getByText("Send whiteboard to assistant")).toBeVisible();
  await expect(wholeMenu.getByRole("menuitem", { name: /\/illustration/ })).toBeVisible();
  await expect(wholeMenu.getByRole("menuitem", { name: /\/technical-illustration/ })).toBeVisible();
  await expect(wholeMenu.getByRole("menuitem", { name: /\/prep/ })).toHaveCount(0);
  await expect(wholeMenu.getByRole("menuitem", { name: "Send without command" })).toBeVisible();
  await expect(wholeMenu.getByRole("menuitem", { name: "Manage commands…" })).toBeVisible();

  // Send whole board without command to capture whole-board PNG dimensions for comparison
  await wholeMenu.getByRole("menuitem", { name: "Send without command" }).click();
  const composer = page.getByTestId("chat-composer");
  await expect(composer).toBeVisible();
  await expect(composer.locator('[data-attachment="whiteboard-sketch.png"]')).toBeVisible({ timeout: 8_000 });
  const input = page.getByRole("textbox", { name: "Ask a question" });
  await expect(input).toHaveValue("");
  // Clear attachment before testing selection scope
  await composer.getByRole("button", { name: "Remove whiteboard-sketch.png" }).click();

  // 2) Select ONLY the left rectangle -> both main toolbar & ElementToolbar switch to selection scope
  await page.getByRole("button", { name: /^Select/ }).click();
  // Re-measure stage box since opening the chat drawer may wrap the whiteboard toolbar and shift stage top
  const boxAfterChat = await stage.boundingBox();
  expect(boxAfterChat).not.toBeNull();
  // Click the top edge of the left rectangle (drawn at stage-relative x: 110..260, y: 150..230)
  await page.mouse.click(boxAfterChat!.x + 185, boxAfterChat!.y + 150);
  const selectionToolbar = page.getByRole("toolbar", { name: "Selection" });
  await expect(selectionToolbar).toBeVisible();
  await expect(selectionToolbar.getByRole("button", { name: /Refine/ })).toHaveCount(0);

  // (b) Selection bubble Magic Wand button is icon-only (no "Send to assistant" text or dropdown chevron)
  const bubbleWandBtn = selectionToolbar.getByRole("button", { name: "Send to assistant" });
  await expect(bubbleWandBtn).toBeVisible();
  expect((await bubbleWandBtn.textContent())?.trim()).toBe("");
  await expect(bubbleWandBtn.locator("svg")).toHaveCount(1);
  // (e) Duplicate button sits inside the selection bubble
  await expect(selectionToolbar.getByRole("button", { name: "Duplicate selection" })).toBeVisible();

  // Open ElementToolbar magic-wand dropdown while selection is active & capture visual QA screenshot
  await bubbleWandBtn.click();
  const elMenu = page.getByRole("menu", { name: "Send selection to assistant" });
  await expect(elMenu).toBeVisible();
  await expect(elMenu.getByText("Send selection to assistant")).toBeVisible();
  await expect(elMenu.getByLabel("Open in new chat")).not.toBeChecked();
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "phase-20-whiteboard-magic-wand.png"), fullPage: false });
  await elMenu.getByRole("menuitem", { name: /\/technical-illustration/ }).click();

  // Staged /technical-illustration with slash autocomplete menu dismissed + selection-only PNG cropped much narrower
  await expect(composer.locator('[data-attachment="whiteboard-sketch.png"]')).toBeVisible({ timeout: 8_000 });
  await expect(input).toHaveValue("/technical-illustration ");
  await expect(page.getByRole("listbox", { name: "Saved commands" })).toHaveCount(0);

  await expect.poll(() => uploadedPngs.length).toBe(2);
  // Selection snapshot covers only the 150px-wide left rectangle (+ padding), significantly narrower than whole 670px-wide board
  expect(uploadedPngs[1].width).toBeLessThan(uploadedPngs[0].width * 0.6);

  // Send to Co-Pilot and pin refined vector back to whiteboard
  await input.fill("/technical-illustration Length 600 mm, height 120 mm, 2x M12 holes in 5083 aluminum.");
  await composer.getByRole("button", { name: "Send", exact: true }).click();

  const bracketCard = page.locator('[data-illustration-card="bracket-600"]').first();
  await expect(bracketCard).toBeVisible({ timeout: 10_000 });

  await bracketCard.getByRole("button", { name: "Insert" }).click();
  await page.getByRole("menuitem", { name: "Pin to whiteboard" }).click();

  const pinnedVector = stage.locator('[data-board-element-kind="illustration"]');
  await expect(pinnedVector).toHaveCount(1);
  await expect(pinnedVector.locator("svg.eng-stage-svg")).toBeVisible();
  // Clean edge-to-edge presentation on whiteboard: NO title/units header bar inside the pinned element
  await expect(pinnedVector.getByText("Aluminum Mounting Bracket")).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Illustration" })).toBeVisible();

  await expect.poll(
    () =>
      saves.some((s) => {
        try {
          const parsed = JSON.parse(String(s.content));
          return Array.isArray(parsed.elements) && parsed.elements.some((e: { kind: string }) => e.kind === "illustration");
        } catch {
          return false;
        }
      }),
    { timeout: 8_000 },
  ).toBe(true);

  // Screenshot: Whiteboard with clean edge-to-edge pinned vector illustration + chat side-by-side
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "phase-20-whiteboard-vector.png"), fullPage: false });

  // Opening fullscreen from ElementToolbar shows controls header (Fit to window, Markup, Export), NO footer, NO Insert
  await page.getByRole("toolbar", { name: "Illustration" }).getByRole("button", { name: "Open fullscreen" }).click();
  const fullDialog = page.getByRole("dialog", { name: /Technical illustration: Aluminum Mounting Bracket/ });
  await expect(fullDialog).toBeVisible();
  await expect(fullDialog.locator("[data-illustration-header]")).toBeVisible();
  await expect(fullDialog.locator("[data-illustration-header]").getByRole("button", { name: "Fit to window" })).toBeVisible();
  await expect(fullDialog.locator("[data-illustration-header]").getByRole("button", { name: "Markup & Revise" })).toBeVisible();
  await expect(fullDialog.locator("[data-illustration-header]").getByRole("button", { name: "Insert" })).toHaveCount(0);
  await expect(fullDialog.locator("[data-illustration-footer]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(fullDialog).toHaveCount(0);

  // (c) "Open in new chat" toggle starts a fresh conversation while staging the whiteboard sketch & command
  await expect(page.getByText("Refined 600 × 120 mm aluminum mounting bracket:")).toBeVisible();
  await mainToolbar.getByRole("button", { name: "Send to assistant" }).click();
  const newChatMenu = page.getByRole("menu", { name: "Send selection to assistant" });
  await expect(newChatMenu).toBeVisible();
  const newChatCheckbox = newChatMenu.getByLabel("Open in new chat");
  await newChatCheckbox.check();
  await expect(newChatCheckbox).toBeChecked();
  // Toggling the checkbox keeps the menu open
  await expect(newChatMenu).toBeVisible();
  await newChatMenu.getByRole("menuitem", { name: /\/illustration/ }).first().click();

  // Previous thread's reply is cleared (blank new chat), and the staged file + /illustration command are preserved
  await expect(page.getByText("Refined 600 × 120 mm aluminum mounting bracket:")).toHaveCount(0);
  await expect(composer.locator('[data-attachment="whiteboard-sketch.png"]')).toBeVisible({ timeout: 8_000 });
  await expect(input).toHaveValue("/illustration ");
  await expect(page.getByRole("listbox", { name: "Saved commands" })).toHaveCount(0);

  // 3) Click "Manage commands…" -> SpacePreferences Saved prompts shows Whiteboard badge and round-trips whiteboard field on PUT
  await mainToolbar.getByRole("button", { name: "Send to assistant" }).click();
  await page.getByRole("menuitem", { name: "Manage commands…" }).click();
  await expect(page).toHaveURL(/\/space-preferences#commands$/);

  const promptsSection = page.locator("section#commands");
  await expect(promptsSection).toBeVisible();
  // /illustration and /technical-illustration show Whiteboard pill; /prep does not
  await expect(promptsSection.getByText("Whiteboard", { exact: true })).toHaveCount(2);

  // Edit /prep, toggle on "Show in Whiteboard 'Send to assistant' menu", and verify PUT sends whiteboard: true
  await promptsSection.getByRole("button", { name: "Edit" }).first().click();
  const wbCheckbox = promptsSection.getByLabel("Show in Whiteboard 'Send to assistant' menu");
  await expect(wbCheckbox).not.toBeChecked();
  await wbCheckbox.check();
  await promptsSection.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => promptSaves.length).toBe(1);
  expect(promptSaves[0].method).toBe("PUT");
  expect(promptSaves[0].body.whiteboard).toBe(true);
  await expect(promptsSection.getByText("Whiteboard", { exact: true })).toHaveCount(3);

  expect(errors).toEqual([]);
});

test("4. Note illustration hides chrome by default, chat-only source, hover controls, width/height resize persistence & WidgetRemovalGuard", async ({ page }) => {
  const errors: string[] = [];
  const saves: Record<string, unknown>[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApp(page);

  let noteState: "draft" | "published" = "draft";
  let noteContent = `# C7801 Hydrostatic Stability Check\n\nMidship section geometry at full-load displacement:\n\n\`\`\`illustration\n${JSON.stringify(HYDROSTATIC_SCENE)}\n\`\`\`\n\nVerify freeboard margin against ISO 12217-1 Category A.`;

  await page.route(/\/api\/notes\/file(\?|$)/, async (route) => {
    const req: Request = route.request();
    if (req.method() === "GET") {
      return route.fulfill({
        json: {
          path: "C7801/Midship Section.md",
          frontmatter: { title: "Midship Section", state: noteState, tags: ["stability", "c7801"] },
          content: noteContent,
        },
      });
    }
    const body = req.postDataJSON() as Record<string, unknown>;
    saves.push(body);
    if (typeof body.content === "string") noteContent = body.content;
    if (body.state === "published" || body.state === "draft") noteState = body.state;
    return route.fulfill({
      json: {
        path: "C7801/Midship Section.md",
        frontmatter: { title: "Midship Section", state: noteState, tags: ["stability", "c7801"] },
        content: noteContent,
      },
    });
  });

  await page.goto(`${BASE_URL}/note?space=1&path=C7801/Midship+Section.md`);
  await page.evaluate(() => {
    localStorage.setItem("copilot.chatOpen", "false");
  });
  await page.reload();

  const noteFrame = page.locator("[data-illustration-frame]").first();
  const noteCard = noteFrame.locator('[data-illustration-card="midship-section"]');
  await expect(noteCard).toBeVisible({ timeout: 10_000 });
  await expect(noteCard.locator('[data-datum-id="wl"]')).toBeVisible();
  await expect(noteCard.locator('[data-marker-id="G"]')).toBeVisible();

  // (c) Header & footer are hidden by default in notes
  await expect(noteCard).toHaveAttribute("data-illustration-chrome", "hidden");
  await expect(noteCard.locator("[data-illustration-header]")).toHaveCount(0);
  await expect(noteCard.locator("[data-illustration-footer]")).toHaveCount(0);

  // (d) Chat-only creation source: no toolbar button and no /illustration slash option
  await expect(page.getByRole("button", { name: "Insert technical illustration" })).toHaveCount(0);
  const editor = page.locator(".ProseMirror");
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/illustration");
  await expect(page.getByRole("option", { name: /Illustration/ })).toHaveCount(0);
  // Clean up typed text
  for (let i = 0; i < "/illustration".length; i++) await page.keyboard.press("Backspace");

  // (c) Hovering reveals top-right front hover bar (Fit to window, Markup & Revise, Export, Expand, Remove; NO Show/Hide controls, NO Insert)
  await noteCard.scrollIntoViewIfNeeded();
  await noteCard.hover();
  const hoverControls = noteCard.locator("[data-illustration-hover-controls]");
  await expect(hoverControls).toBeVisible();
  await expect(hoverControls).toHaveCSS("opacity", "1");
  await expect(hoverControls.getByRole("button", { name: "Fit to window" })).toBeVisible();
  await expect(hoverControls.getByRole("button", { name: "Show controls" })).toHaveCount(0);
  await expect(hoverControls.getByRole("button", { name: "Hide controls" })).toHaveCount(0);
  await expect(hoverControls.getByRole("button", { name: "Markup & Revise" })).toBeVisible();
  await expect(hoverControls.getByRole("button", { name: "Export" })).toBeVisible();
  await expect(hoverControls.getByRole("button", { name: "Expand fullscreen" })).toBeVisible();
  await expect(hoverControls.getByRole("button", { name: "Remove illustration" })).toBeVisible();
  await expect(hoverControls.getByRole("button", { name: "Insert" })).toHaveCount(0);
  await expect(noteCard.locator("[data-illustration-header]")).toHaveCount(0);

  // Verify bottom vertical resize handle matches horizontal side handles (accent pill, 90° rotated)
  const rightHandle = noteFrame.locator('[data-resize-handle="right"]');
  const heightHandle = noteFrame.locator('[data-resize-handle="height"]');
  await expect(heightHandle).toHaveAttribute("role", "separator");
  await expect(heightHandle).toHaveAttribute("aria-orientation", "horizontal");
  await expect(heightHandle).toHaveClass(/\bbg-accent\b/);
  await expect(heightHandle).toHaveClass(/\bh-2\b/);
  await expect(heightHandle).toHaveClass(/\bw-10\b/);
  await expect(heightHandle).toHaveClass(/\brounded-full\b/);
  await expect(heightHandle).toHaveClass(/\bborder-background\b/);
  await expect(heightHandle).toHaveCSS("opacity", "1");
  const rightHandleStyle = await rightHandle.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, border: cs.borderColor, radius: cs.borderRadius };
  });
  const heightHandleStyle = await heightHandle.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, border: cs.borderColor, radius: cs.borderRadius };
  });
  expect(heightHandleStyle).toEqual(rightHandleStyle);

  // Capture clean note illustration screenshot (with front hover controls & matching accent resize handles visible)
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "phase-20-note-illustration.png"), fullPage: false });

  // Zoom the embedded note illustration and verify Fit to window in front hover bar resets zoom cleanly
  const noteSvg = noteCard.locator("svg.eng-stage-svg");
  const noteViewport = noteCard.locator("svg.eng-stage-svg > g[transform]");
  await expect(noteViewport).toHaveAttribute("transform", "translate(0,0) scale(1)");
  const noteSvgBox = await noteSvg.boundingBox();
  expect(noteSvgBox).not.toBeNull();
  await page.mouse.move(noteSvgBox!.x + noteSvgBox!.width * 0.5, noteSvgBox!.y + noteSvgBox!.height * 0.5);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -180);
  await page.keyboard.up("Control");
  await expect(noteViewport).not.toHaveAttribute("transform", "translate(0,0) scale(1)");
  await noteCard.hover();
  await hoverControls.getByRole("button", { name: "Fit to window" }).click();
  await expect(noteViewport).toHaveAttribute("transform", "translate(0,0) scale(1)");

  // Attempt removal from hover bar -> WidgetRemovalGuard intercepts with alertdialog
  await noteCard.hover();
  await noteCard.locator("[data-illustration-hover-controls]").getByRole("button", { name: "Remove illustration" }).click();
  const guardDialog = page.getByRole("alertdialog");
  await expect(guardDialog).toBeVisible();
  await expect(guardDialog).toContainText("Remove technical illustration?");
  await guardDialog.getByRole("button", { name: "Keep Widget" }).click();
  await expect(guardDialog).toHaveCount(0);
  await expect(noteCard).toBeVisible();

  // (e) Drag right width handle inward to snap to 75% and drag bottom height handle downward to grow height
  const mediaEl = noteFrame.locator("[data-illustration-media]");
  const beforeBox = await mediaEl.boundingBox();
  expect(beforeBox).not.toBeNull();

  await noteFrame.hover();
  const rhBox = await rightHandle.boundingBox();
  expect(rhBox).not.toBeNull();
  await page.mouse.move(rhBox!.x + rhBox!.width / 2, rhBox!.y + rhBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(rhBox!.x - beforeBox!.width * 0.13, rhBox!.y + rhBox!.height / 2, { steps: 10 });
  await expect(noteFrame.locator(".media-width-label")).toHaveText("75%");
  await page.mouse.up();

  const hhBox = await heightHandle.boundingBox();
  expect(hhBox).not.toBeNull();
  await page.mouse.move(hhBox!.x + hhBox!.width / 2, hhBox!.y + hhBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(hhBox!.x + hhBox!.width / 2, hhBox!.y + 110, { steps: 10 });
  await page.mouse.up();

  // Wait for layout to persist in saved note markdown
  await expect.poll(
    () => {
      const m = /```illustration\n(.*)\n```/.exec(noteContent);
      if (!m) return null;
      const parsed = JSON.parse(m[1]) as { layout?: { width?: number; height?: number } };
      return parsed.layout ?? null;
    },
    { timeout: 8_000 },
  ).toMatchObject({ width: 75 });

  const persistedMatch = /```illustration\n(.*)\n```/.exec(noteContent);
  const persistedLayout = (JSON.parse(persistedMatch![1]) as { layout: { width: number; height: number } }).layout;
  expect(persistedLayout.width).toBe(75);
  expect(persistedLayout.height).toBeGreaterThanOrEqual(480);

  // Publish note and reload -> verify NoteMarkdown honors custom width, height, and hidden chrome in read-only mode
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.locator("article.note-body")).toBeVisible({ timeout: 10_000 });
  await page.reload();

  const roFrame = page.locator("article.note-body [data-illustration-frame]").first();
  const roMedia = roFrame.locator("[data-illustration-media]");
  const roCard = roFrame.locator('[data-illustration-card="midship-section"]');
  await expect(roCard).toBeVisible({ timeout: 10_000 });
  await expect(roCard).toHaveAttribute("data-illustration-chrome", "hidden");
  await expect(roMedia).toHaveAttribute("style", /--media-scale:\s*0\.75/);
  const roSvgBox = await roCard.locator("svg.eng-stage-svg").boundingBox();
  expect(roSvgBox).not.toBeNull();
  expect(Math.abs(roSvgBox!.height - persistedLayout.height)).toBeLessThanOrEqual(4);
  await expect(page.locator("article.note-body pre")).toHaveCount(0);

  // Published (read-only) mode keeps inline header hidden and exposes Fit to window, Export, Expand directly in front hover bar
  await expect(roCard.locator("[data-illustration-header]")).toHaveCount(0);
  await expect(roCard.locator("[data-illustration-footer]")).toHaveCount(0);
  await roCard.hover();
  const roHover = roCard.locator("[data-illustration-hover-controls]");
  await expect(roHover).toBeVisible();
  await expect(roHover).toHaveCSS("opacity", "1");
  await expect(roHover.getByRole("button", { name: "Fit to window" })).toBeVisible();
  await expect(roHover.getByRole("button", { name: "Export" })).toBeVisible();
  await expect(roHover.getByRole("button", { name: "Expand fullscreen" })).toBeVisible();
  await expect(roHover.getByRole("button", { name: "Show controls" })).toHaveCount(0);
  await expect(roHover.getByRole("button", { name: "Hide controls" })).toHaveCount(0);
  await expect(roHover.getByRole("button", { name: "Markup & Revise" })).toHaveCount(0);
  await expect(roHover.getByRole("button", { name: "Insert" })).toHaveCount(0);
  await expect(roHover.getByRole("button", { name: "Remove illustration" })).toHaveCount(0);

  // Zoom in Published mode and confirm Fit to window resets cleanly
  const roViewport = roCard.locator("svg.eng-stage-svg > g[transform]");
  await expect(roViewport).toHaveAttribute("transform", "translate(0,0) scale(1)");
  await page.mouse.move(roSvgBox!.x + roSvgBox!.width * 0.5, roSvgBox!.y + roSvgBox!.height * 0.5);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -180);
  await page.keyboard.up("Control");
  await expect(roViewport).not.toHaveAttribute("transform", "translate(0,0) scale(1)");
  await roCard.hover();
  await roHover.getByRole("button", { name: "Fit to window" }).click();
  await expect(roViewport).toHaveAttribute("transform", "translate(0,0) scale(1)");

  // Screenshot: Published note illustration with front hover bar (Fit to window, Export, Expand — no Show controls/Markup/Insert)
  await roCard.hover();
  await expect(roHover).toHaveCSS("opacity", "1");
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "phase-20-published-illustration.png"), fullPage: false });

  expect(errors).toEqual([]);
});

test("5. Embedded note illustration with exaggeration exposes scale buttons and Fit to window in front hover bar without overflow", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApp(page);

  const narrowExagScene = { ...BEAM_SCENE, layout: { width: 50, showChrome: true } };
  const noteContent = `# Beam Check\n\n\`\`\`illustration\n${JSON.stringify(narrowExagScene)}\n\`\`\`\n`;

  await page.route(/\/api\/notes\/file(\?|$)/, async (route) => {
    const req: Request = route.request();
    if (req.method() === "GET") {
      return route.fulfill({
        json: {
          path: "C7801/Midship Section.md",
          frontmatter: { title: "Beam Check", state: "draft" },
          content: noteContent,
        },
      });
    }
    const body = req.postDataJSON() as Record<string, unknown>;
    return route.fulfill({
      json: {
        path: "C7801/Midship Section.md",
        frontmatter: { title: "Beam Check", state: "draft" },
        content: body.content ?? noteContent,
      },
    });
  });

  await page.goto(`${BASE_URL}/note?space=1&path=C7801/Midship+Section.md`);
  await page.evaluate(() => {
    localStorage.setItem("copilot.chatOpen", "false");
  });
  await page.reload();

  const card = page.locator('[data-illustration-card="beam-4m"]').first();
  await expect(card).toBeVisible({ timeout: 10_000 });
  // Even if legacy layout.showChrome is true, embedded notes stay on the front hover bar
  await expect(card).toHaveAttribute("data-illustration-chrome", "hidden");
  await expect(card.locator("[data-illustration-header]")).toHaveCount(0);

  await card.hover();
  const hoverControls = card.locator("[data-illustration-hover-controls]");
  await expect(hoverControls).toBeVisible();
  await expect(hoverControls).toHaveCSS("opacity", "1");
  await expect(hoverControls.getByRole("button", { name: "Show controls" })).toHaveCount(0);
  await expect(hoverControls.getByRole("button", { name: "Fit to window" })).toBeVisible();
  await expect(hoverControls.getByRole("group", { name: "Exaggeration scale" })).toBeVisible();

  // Verify exaggeration toggle works directly from front hover bar
  await hoverControls.getByRole("button", { name: "5×" }).click();
  await expect(card.getByText("Deflection 5×")).toBeVisible();
  await hoverControls.getByRole("button", { name: "Auto" }).click();
  await expect(card.getByText("Deflection 45×")).toBeVisible();

  // Verify hover bar wraps cleanly inside the narrow 50%-width card without horizontal overflow/clipping
  const cardBox = await card.boundingBox();
  const hoverBox = await hoverControls.boundingBox();
  expect(cardBox).not.toBeNull();
  expect(hoverBox).not.toBeNull();
  expect(hoverBox!.x).toBeGreaterThanOrEqual(cardBox!.x);
  expect(hoverBox!.x + hoverBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);

  expect(errors).toEqual([]);
});
