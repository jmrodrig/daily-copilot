import { expect, test, type Page, type Request } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Technical SVG Illustrations E2E QA suite (Phase 20).
 * Covers:
 * 1. Chat ```illustration rendering, interactive controls, zoom/hover/exaggeration, streaming draft & invalid fallback.
 * 2. Markup & Revise fullscreen modal -> composited PNG upload + world coordinates auto-sent to Co-Pilot chat.
 * 3. Whiteboard "Refine with Co-pilot" sketch staging -> refined CAD SVG -> "Pin to whiteboard" crisp vector element.
 * 4. Note ```illustration embed, `/illustration` slash command, `Insert into open note`, read-only publish & WidgetRemovalGuard.
 *
 * Captures visual QA screenshots in `desktop/screenshots/`.
 */

const BASE_URL = process.env.BASE_URL ?? "http://localhost:5173";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOTS_DIR = path.resolve(__dirname, "../screenshots");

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

async function mockApp(page: Page) {
  await page.emulateMedia({ colorScheme: "dark" });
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
  await page.route("**/api/prompts*", (route) => route.fulfill({ json: [] }));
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
}

test("1 & 2. Chat illustration rendering, controls, invalid fallback, and Markup & Revise auto-send with world coordinates", async ({ page }) => {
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

  // Ensure wide enough chat drawer for crisp visual QA screenshot
  await page.evaluate(() => {
    localStorage.setItem("copilot.chatOpen", "true");
    localStorage.setItem("copilot.paneWidths", JSON.stringify({ left: 250, task: 400, chat: 560 }));
  });
  await page.reload();

  // Ask Co-Pilot for a beam illustration
  const input = page.getByRole("textbox", { name: "Ask a question" });
  await input.fill("Illustrate a 4 m simply supported steel beam with a 12 kN point load at x=1.5 m");
  await page.getByRole("button", { name: "Send" }).click();

  const card = page.locator('[data-illustration-card="beam-4m"]').first();
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card.locator("svg.eng-stage-svg")).toBeVisible();
  await expect(card.locator('[data-layer="primary"]')).toBeVisible();
  await expect(card.locator('[data-layer="vectors"]')).toBeVisible();
  await expect(card.locator('[data-layer="dimensions"]')).toBeVisible();
  await expect(card.locator('[data-layer="markers"]')).toBeVisible();
  await expect(card.getByText("11.25 kNm").first()).toBeVisible();

  // Test interactive controls: Exaggeration toggle, Zoom in/Fit, Hover cursor world coordinates
  await card.getByRole("button", { name: "5×" }).click();
  await expect(card.getByText("Deflection 5×")).toBeVisible();
  await card.getByRole("button", { name: "Auto" }).click();
  await expect(card.getByText("Deflection 45×")).toBeVisible();

  await card.getByRole("button", { name: "Zoom in" }).click();
  await expect(card.getByRole("button", { name: "Fit illustration" })).toHaveText("130%");
  await card.getByRole("button", { name: "Fit illustration" }).click();
  await expect(card.getByRole("button", { name: "Fit illustration" })).toHaveText("100%");

  const svgBox = await card.locator("svg.eng-stage-svg").boundingBox();
  expect(svgBox).not.toBeNull();
  await page.mouse.move(svgBox!.x + svgBox!.width * 0.45, svgBox!.y + svgBox!.height * 0.5);
  await expect(card.getByTestId("illustration-cursor-coords")).toBeVisible();

  // Screenshot 1: Chat illustration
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

  // Optional revision notes
  await modal.getByRole("textbox", { name: "Revision notes" }).fill("Update support reactions and Mmax readout");

  // Screenshot 2: Markup & Revise modal
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "phase-20-markup-modal.png"), fullPage: false });

  // Auto-send revision to Co-Pilot
  await modal.getByRole("button", { name: "Send revision to Co-pilot" }).click();
  await expect(modal).toHaveCount(0, { timeout: 10_000 });

  // Verify composited PNG was uploaded and auto-sent with world coordinates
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

  // Revised illustration renders in chat
  await expect(page.getByText("17.25 kNm")).toBeVisible({ timeout: 10_000 });

  // Verify invalid JSON fallback + raw JSON toggle
  await input.fill("Give me a broken illustration");
  await page.getByRole("button", { name: "Send" }).click();
  const fallback = page.getByTestId("illustration-invalid-fallback");
  await expect(fallback).toBeVisible({ timeout: 10_000 });
  await fallback.getByRole("button", { name: "Show raw JSON" }).click();
  await expect(fallback.locator("pre")).toContainText('"broken"');

  expect(errors).toEqual([]);
});

test("3. Whiteboard Refine with Co-pilot stages sketch, and Pin to whiteboard lands crisp vector element", async ({ page }) => {
  const errors: string[] = [];
  const saves: Record<string, unknown>[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApp(page);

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
    (route) => route.fulfill({ json: { url: "/api/notes/image/whiteboard-sketch.png?space_id=1" } }),
  );
  await page.route(
    (url) => url.pathname === "/api/chat/stream",
    (route) => {
      const reply = `Refined 600 × 120 mm aluminum mounting bracket:\n\n${fenceIllustration(BRACKET_SCENE)}`;
      const done = { type: "done", response: { reply, proposed_edits: [], written_paths: [], tool_calls: [] } };
      return route.fulfill({ status: 200, contentType: "application/x-ndjson", body: JSON.stringify(done) + "\n" });
    },
  );

  // Start with chat collapsed so we verify Refine auto-opens the chat drawer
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

  // Draw a bracket rectangle + freehand bolt holes on the whiteboard
  await page.getByRole("button", { name: /^Rectangle/ }).click();
  await page.mouse.move(box!.x + 120, box!.y + 140);
  await page.mouse.down();
  await page.mouse.move(box!.x + 420, box!.y + 240, { steps: 8 });
  await page.mouse.up();

  // Click "Refine with Co-pilot"
  await page.getByRole("button", { name: "Refine with Co-pilot" }).click();

  // Chat drawer auto-opens with staged sketch PNG and editable prompt (NOT auto-sent)
  const composer = page.getByTestId("chat-composer");
  await expect(composer).toBeVisible();
  await expect(composer.locator('[data-attachment="whiteboard-sketch.png"]')).toBeVisible({ timeout: 8_000 });
  const input = page.getByRole("textbox", { name: "Ask a question" });
  await expect(input).toHaveValue(/Refine this whiteboard sketch/);

  // User adds real dimensions before sending
  await input.fill("Refine this sketch: Length 600 mm, height 120 mm, 2x M12 holes in 5083 aluminum.");
  await page.getByRole("button", { name: "Send" }).click();

  // Refined illustration appears in chat
  const bracketCard = page.locator('[data-illustration-card="bracket-600"]').first();
  await expect(bracketCard).toBeVisible({ timeout: 10_000 });

  // Pin refined vector back to whiteboard
  await bracketCard.getByRole("button", { name: "Insert" }).click();
  await page.getByRole("menuitem", { name: "Pin to whiteboard" }).click();

  const pinnedVector = stage.locator('[data-board-element-kind="illustration"]');
  await expect(pinnedVector).toHaveCount(1);
  await expect(pinnedVector.locator("svg.eng-stage-svg")).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Illustration" })).toBeVisible();

  // Verify it persisted in the saved whiteboard JSON as kind: "illustration"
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

  // Screenshot 4: Whiteboard with pinned crisp vector illustration + chat side-by-side
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "phase-20-whiteboard-vector.png"), fullPage: false });

  // Verify pinned vector can open fullscreen interactive card
  await page.getByRole("toolbar", { name: "Illustration" }).getByRole("button", { name: "Open fullscreen" }).click();
  await expect(page.getByRole("dialog", { name: /Technical illustration: Aluminum Mounting Bracket/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: /Technical illustration: Aluminum Mounting Bracket/ })).toHaveCount(0);

  expect(errors).toEqual([]);
});

test("4. Note ```illustration embed, read-only rendering, /illustration slash command, and WidgetRemovalGuard", async ({ page }) => {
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

  const noteCard = page.locator('[data-illustration-frame] [data-illustration-card="midship-section"]');
  await expect(noteCard).toBeVisible({ timeout: 10_000 });
  await expect(noteCard.locator('[data-datum-id="wl"]')).toBeVisible();
  await expect(noteCard.locator('[data-marker-id="G"]')).toBeVisible();
  await expect(noteCard.getByText("0.84 m")).toBeVisible();

  // Screenshot 3: Note with embedded hydrostatic technical illustration (scrolled so full card + footer readouts show)
  await noteCard.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "phase-20-note-illustration.png"), fullPage: false });

  // Attempt removal -> WidgetRemovalGuard intercepts with alertdialog
  await noteCard.getByRole("button", { name: "Insert" }).click();
  await page.getByRole("menuitem", { name: "Remove illustration" }).click();
  const guardDialog = page.getByRole("alertdialog");
  await expect(guardDialog).toBeVisible();
  await expect(guardDialog).toContainText("Remove technical illustration?");

  // Click Keep Widget -> diagram stays intact
  await guardDialog.getByRole("button", { name: "Keep Widget" }).click();
  await expect(guardDialog).toHaveCount(0);
  await expect(noteCard).toBeVisible();

  // Test `/illustration` slash command inserts a starter illustration
  const editor = page.locator(".ProseMirror");
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/illustration");
  const slashOption = page.getByRole("option", { name: /Illustration/ });
  await expect(slashOption).toBeVisible();
  await slashOption.click();
  await expect(page.locator('[data-illustration-card="starter-simply-supported-beam"]')).toBeVisible();

  // Publish note and verify read-only NoteMarkdown renders illustrations cleanly without raw <pre>
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.locator("article.note-body")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('article.note-body [data-illustration-card="midship-section"]')).toBeVisible();
  await expect(page.locator('article.note-body [data-illustration-card="starter-simply-supported-beam"]')).toBeVisible();
  await expect(page.locator("article.note-body pre")).toHaveCount(0);

  expect(errors).toEqual([]);
});
