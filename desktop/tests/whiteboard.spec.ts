import { test, expect, type Page, type Request } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The whiteboard: a `type: whiteboard` note's page, and a ```whiteboard block embedded in a note. Needs `npm run dev`
 * (on :5173, or BASE_URL); every API the page touches is mocked, so nothing is read from or saved to a real space.
 */

const BASE_URL = process.env.BASE_URL ?? "http://localhost:5173";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOTS_DIR = path.resolve(__dirname, "../screenshots");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** A PDF of three pages, each a different shape: 200 × 100, 100 × 200 and 200 × 200 points. */
function threePagePdf(): Buffer {
  const sizes = [
    [200, 100],
    [100, 200],
    [200, 200],
  ];
  const objects: string[] = [];
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(`<< /Type /Pages /Kids [${sizes.map((_, i) => `${3 + i * 2} 0 R`).join(" ")}] /Count ${sizes.length} >>`);
  sizes.forEach(([w, h], i) => {
    const stream = `0 0 1 rg 10 10 ${w - 20} ${h - 20} re f`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents ${4 + i * 2} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

type Board = {
  grid: boolean;
  elements: { id: string; kind: "image" | "pdf"; src: string; page?: number; x: number; y: number; w: number; h: number; z: number; angle?: number }[];
  markup: { strokes: { type: string; points: { x: number; y: number; width: number }[] }[]; comments: unknown[] };
  layout?: { width?: number; height?: number };
};

const board = (b: Partial<Board> = {}): Board => ({ grid: true, elements: [], markup: { strokes: [], comments: [] }, ...b });

/** Open a note with the given front-matter and body; every save is recorded (and echoed back). */
async function openNote(page: Page, frontmatter: Record<string, unknown>, content: string) {
  const errors: string[] = [];
  const saves: Record<string, unknown>[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.route(/\/api\/notes\/file(\?|$)/, async (route) => {
    const request: Request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: { path: "board.md", frontmatter, content } });
    const body = request.postDataJSON() as Record<string, unknown>;
    saves.push(body);
    return route.fulfill({ json: { path: "board.md", frontmatter, content: body.content ?? content } });
  });
  await page.route(/\/api\/tasks(\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/notes\/image$/, (route) => route.fulfill({ json: { url: "/files/new.png" } }));
  await page.route(/\.png$/, (route) => route.fulfill({ body: PNG, contentType: "image/png" }));
  await page.route(/\/files\/doc\.pdf$/, (route) => route.fulfill({ body: threePagePdf(), contentType: "application/pdf" }));

  await page.goto(`${BASE_URL}/note?space=1&path=board.md`);
  await page.locator("[data-whiteboard-stage]").first().waitFor();
  return { errors, saves };
}

/** The board last saved as a whiteboard note's body. */
const lastBoard = (saves: Record<string, unknown>[]) => JSON.parse(String(saves[saves.length - 1].content)) as Board;

async function stageBox(page: Page) {
  const box = await page.locator("[data-whiteboard-stage]").first().boundingBox();
  if (!box) throw new Error("no stage");
  return box;
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

/** Drag a closed loop through the points, back to the first. */
async function loop(page: Page, points: { x: number; y: number }[]) {
  await page.mouse.move(points[0].x, points[0].y);
  await page.mouse.down();
  for (const p of [...points.slice(1), points[0]]) await page.mouse.move(p.x, p.y, { steps: 6 });
  await page.mouse.up();
}

test("a whiteboard note draws, saves, undoes and toggles its grid", async ({ page }) => {
  const { errors, saves } = await openNote(page, { state: "draft", type: "whiteboard" }, JSON.stringify(board()));
  await expect(page.getByRole("toolbar", { name: "Whiteboard tools" })).toBeVisible();
  // `type: whiteboard` shows as the page's layout and a tag, not as a property.
  await expect(page.getByText("whiteboard", { exact: true })).toBeVisible();

  const box = await stageBox(page);
  await drag(page, { x: box.x + 100, y: box.y + 100 }, { x: box.x + 300, y: box.y + 160 });
  await expect.poll(() => saves.length, { timeout: 8000 }).toBeGreaterThan(0);
  expect(lastBoard(saves).markup.strokes).toHaveLength(1);

  // A rectangle, then Undo takes it away again.
  await page.getByRole("button", { name: /^Rectangle/ }).click();
  await drag(page, { x: box.x + 350, y: box.y + 100 }, { x: box.x + 450, y: box.y + 200 });
  await page.keyboard.press("Control+z");
  await page.getByRole("button", { name: "Grid (G)" }).click();
  await expect.poll(() => saves.length && lastBoard(saves).grid, { timeout: 8000 }).toBe(false);
  expect(lastBoard(saves).markup.strokes).toHaveLength(1);
  await expect(page.locator("[data-whiteboard-stage]")).not.toHaveAttribute("style", /linear-gradient/);
  expect(errors).toEqual([]);
});

test("a held right click erases with the eraser, then hands back the tool it held", async ({ page }) => {
  const { errors, saves } = await openNote(page, { state: "draft", type: "whiteboard" }, JSON.stringify(board()));
  const pen = page.getByRole("button", { name: /^Pen/ });
  const eraser = page.getByRole("button", { name: /^Lasso eraser/ });
  const box = await stageBox(page);
  await drag(page, { x: box.x + 150, y: box.y + 150 }, { x: box.x + 250, y: box.y + 170 });
  await expect.poll(() => saves.length && lastBoard(saves).markup.strokes.length, { timeout: 8000 }).toBe(1);
  await expect(pen).toHaveAttribute("aria-pressed", "true");

  // Held, the right button swaps in the eraser, and a loop round the stroke deletes it.
  const around = [
    { x: box.x + 120, y: box.y + 120 },
    { x: box.x + 280, y: box.y + 120 },
    { x: box.x + 280, y: box.y + 200 },
    { x: box.x + 120, y: box.y + 200 },
  ];
  await page.mouse.move(around[0].x, around[0].y);
  await page.mouse.down({ button: "right" });
  await expect(eraser).toHaveAttribute("aria-pressed", "true");
  for (const p of [...around.slice(1), around[0]]) await page.mouse.move(p.x, p.y, { steps: 6 });
  await page.mouse.up({ button: "right" });

  // Let go, the pen is back, without another right click, and draws again.
  await expect(pen).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => lastBoard(saves).markup.strokes.length, { timeout: 8000 }).toBe(0);
  await drag(page, { x: box.x + 150, y: box.y + 250 }, { x: box.x + 250, y: box.y + 270 });
  await expect.poll(() => lastBoard(saves).markup.strokes.length, { timeout: 8000 }).toBe(1);
  expect(errors).toEqual([]);
});

test("floating elements are picked, dragged, scaled, restacked and deleted", async ({ page }) => {
  const content = JSON.stringify(
    board({
      elements: [
        { id: "a", kind: "image", src: "/files/a.png", x: 0, y: 0, w: 200, h: 100, z: 0 },
        { id: "b", kind: "image", src: "/files/b.png", x: 300, y: 0, w: 100, h: 100, z: 1 },
      ],
    }),
  );
  const { errors, saves } = await openNote(page, { state: "draft", type: "whiteboard" }, content);
  await page.getByRole("button", { name: /^Select/ }).click();

  // The board's fitted at 100%, centered on its content (0..400 × 0..100): the world's origin is at the stage's
  // center less (200, 50).
  const box = await stageBox(page);
  const origin = { x: box.x + box.width / 2 - 200, y: box.y + box.height / 2 - 50 };
  const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

  // Click A: its toolbar shows. Drag it right by 20 and down by 30.
  await drag(page, at(100, 50), at(120, 80));
  await expect(page.getByRole("toolbar", { name: "Image" })).toBeVisible();
  await expect.poll(() => saves.length && lastBoard(saves).elements.find((e) => e.id === "a")?.x, { timeout: 8000 }).toBe(20);
  expect(lastBoard(saves).elements.find((e) => e.id === "a")?.y).toBe(30);

  // Scale it from its bottom-right corner (now at 220, 130): its shape is kept.
  await drag(page, at(220, 130), at(420, 230));
  await expect.poll(() => lastBoard(saves).elements.find((e) => e.id === "a")?.w, { timeout: 8000 }).toBeGreaterThan(300);
  const a = lastBoard(saves).elements.find((e) => e.id === "a")!;
  expect(a.w / a.h).toBeCloseTo(2, 1);
  expect([a.x, a.y]).toEqual([20, 30]);

  // A is behind B: bring it forward, then send it back.
  await page.getByRole("button", { name: "Bring forward" }).click();
  await expect.poll(() => lastBoard(saves).elements.find((e) => e.id === "a")?.z, { timeout: 8000 }).toBe(1);
  expect(lastBoard(saves).elements.find((e) => e.id === "b")?.z).toBe(0);
  await page.getByRole("button", { name: "Send to back" }).click();
  await expect.poll(() => lastBoard(saves).elements.find((e) => e.id === "a")?.z, { timeout: 8000 }).toBe(0);

  // Delete removes it.
  await page.keyboard.press("Delete");
  await expect.poll(() => lastBoard(saves).elements.map((e) => e.id), { timeout: 8000 }).toEqual(["b"]);
  expect(errors).toEqual([]);
});

test("a floating element is turned from its rotate handle, and picked and erased with a lasso", async ({ page }) => {
  const content = JSON.stringify(board({ elements: [{ id: "a", kind: "image", src: "/files/a.png", x: 0, y: 0, w: 200, h: 100, z: 0 }] }));
  const { errors, saves } = await openNote(page, { state: "draft", type: "whiteboard" }, content);
  await page.getByRole("button", { name: /^Select/ }).click();

  // Fitted at 100%, centered on the image (0..200 × 0..100).
  const box = await stageBox(page);
  const origin = { x: box.x + box.width / 2 - 100, y: box.y + box.height / 2 - 50 };
  const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

  // Pick it, then drag its rotate handle (24px above its top's middle) round to its right: a quarter turn.
  await page.mouse.click(at(100, 50).x, at(100, 50).y);
  await expect(page.getByRole("toolbar", { name: "Image" })).toBeVisible();
  await drag(page, at(100, -24), at(250, 50));
  await expect.poll(() => saves.length && lastBoard(saves).elements[0].angle, { timeout: 8000 }).toBeCloseTo(Math.PI / 2, 1);
  // Turned about its center, which stays put.
  expect([lastBoard(saves).elements[0].x, lastBoard(saves).elements[0].y]).toEqual([0, 0]);
  // Now upright it's 100 wide and 200 tall: a press on what was its right end, off its new shape, picks nothing.
  await page.mouse.click(at(190, 50).x, at(190, 50).y);
  await expect(page.getByRole("toolbar", { name: "Image" })).toHaveCount(0);

  // A lasso around its center picks it.
  const around = [at(-80, -80), at(280, -80), at(280, 180), at(-80, 180)];
  await loop(page, around);
  await expect(page.getByRole("toolbar", { name: "Image" })).toBeVisible();

  // The lasso eraser deletes it.
  await page.keyboard.press("Escape");
  await page.keyboard.press("e");
  await loop(page, around);
  await expect.poll(() => lastBoard(saves).elements, { timeout: 8000 }).toEqual([]);
  expect(errors).toEqual([]);
});

test("a whiteboard note's board goes fullscreen and back", async ({ page }) => {
  const { errors } = await openNote(page, { state: "draft", type: "whiteboard" }, JSON.stringify(board()));
  const before = await stageBox(page);
  await page.getByRole("button", { name: "Fullscreen" }).click();
  const viewport = page.viewportSize()!;
  await expect.poll(async () => (await stageBox(page)).width).toBe(viewport.width);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await stageBox(page)).width).toBe(before.width);
  await expect(page.getByRole("button", { name: "Fullscreen", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("images and PDFs are inserted, and a PDF's page set", async ({ page }) => {
  const content = JSON.stringify(board({ elements: [{ id: "p", kind: "pdf", src: "/files/doc.pdf", page: 0, x: 0, y: 0, w: 200, h: 100, z: 0 }] }));
  const { errors, saves } = await openNote(page, { state: "draft", type: "whiteboard" }, content);
  await expect(page.getByText("Loading PDF…")).toHaveCount(0, { timeout: 10_000 });

  await page.getByRole("button", { name: /^Select/ }).click();
  const box = await stageBox(page);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const toolbar = page.getByRole("toolbar", { name: "PDF" });
  await expect(toolbar).toContainText("/ 3");
  // Page 2 is tall: the element keeps its width and takes the page's shape.
  await toolbar.getByRole("button", { name: "Next page" }).click();
  await expect.poll(() => saves.length && lastBoard(saves).elements[0].page, { timeout: 8000 }).toBe(1);
  expect(lastBoard(saves).elements[0].w).toBe(200);
  expect(lastBoard(saves).elements[0].h).toBe(400);
  await toolbar.getByLabel("Set page").fill("3");
  await toolbar.getByLabel("Set page").press("Enter");
  await expect.poll(() => lastBoard(saves).elements[0].page, { timeout: 8000 }).toBe(2);
  expect(lastBoard(saves).elements[0].h).toBe(200);

  // Insert an image: it's uploaded, pinned on top, and picked.
  await page.locator('input[type="file"][accept*="image"]').setInputFiles({ name: "new.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByRole("toolbar", { name: "Image" })).toBeVisible();
  await expect.poll(() => lastBoard(saves).elements.length, { timeout: 8000 }).toBe(2);
  const inserted = lastBoard(saves).elements.find((e) => e.kind === "image")!;
  expect(inserted.src).toBe("/files/new.png");
  expect(inserted.z).toBe(1);
  expect(errors).toEqual([]);
});

test("a whiteboard embedded in a note is edited in place and saved as a fenced block", async ({ page }) => {
  const content = `Before the board.\n\n\`\`\`whiteboard\n${JSON.stringify(board())}\n\`\`\`\n\nAfter the board.`;
  const { errors, saves } = await openNote(page, { state: "draft" }, content);
  await expect(page.locator(".ProseMirror")).toContainText("Before the board.");
  await expect(page.locator(".ProseMirror")).toContainText("After the board.");

  const box = await stageBox(page);
  await drag(page, { x: box.x + 80, y: box.y + 80 }, { x: box.x + 240, y: box.y + 140 });
  await expect.poll(() => saves.length, { timeout: 8000 }).toBeGreaterThan(0);
  const saved = String(saves[saves.length - 1].content);
  const match = /```whiteboard\n(.*)\n```/.exec(saved);
  expect(match).not.toBeNull();
  expect((JSON.parse(match![1]) as Board).markup.strokes).toHaveLength(1);
  expect(saved).toContain("Before the board.");
  expect(saved).toContain("After the board.");

  // Fullscreen and back.
  await page.getByRole("button", { name: "Fullscreen" }).first().click();
  await expect(page.getByRole("dialog", { name: "Whiteboard" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Whiteboard" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a published note shows its embedded whiteboard read-only", async ({ page }) => {
  const stroke = { type: "line", color: "#ef4444", points: [{ x: 0, y: 0, width: 4 }, { x: 100, y: 50, width: 4 }] };
  const content = `Intro.\n\n\`\`\`whiteboard\n${JSON.stringify(board({ markup: { strokes: [stroke], comments: [] } }))}\n\`\`\``;
  const { errors } = await openNote(page, { state: "published" }, content);
  await expect(page.locator("[data-whiteboard-stage]")).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Whiteboard tools" })).toHaveCount(0);
  await expect(page.locator("pre")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("selected strokes and floating elements duplicate via bubble button and Ctrl+D, and undo cleanly", async ({ page }) => {
  const stroke = { type: "rect", color: "#ffffff", points: [{ x: 260, y: 10, width: 4 }, { x: 340, y: 90, width: 4 }] };
  const content = JSON.stringify(
    board({
      elements: [{ id: "a", kind: "image", src: "/files/a.png", x: 0, y: 0, w: 200, h: 100, z: 0 }],
      markup: { strokes: [stroke], comments: [] },
    }),
  );
  const { errors, saves } = await openNote(page, { state: "draft", type: "whiteboard" }, content);
  await page.getByRole("button", { name: /^Select/ }).click();

  // Fitted at 100%, centered on content (0..340 × 0..100 -> center at 170, 50).
  const box = await stageBox(page);
  const origin = { x: box.x + box.width / 2 - 170, y: box.y + box.height / 2 - 50 };
  const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

  // Click floating element A -> selection bubble has icon-only Magic Wand and Duplicate button.
  await page.mouse.click(at(100, 50).x, at(100, 50).y);
  const imgToolbar = page.getByRole("toolbar", { name: "Image" });
  await expect(imgToolbar).toBeVisible();
  const wandBtn = imgToolbar.getByRole("button", { name: "Send to assistant" });
  expect((await wandBtn.textContent())?.trim()).toBe("");
  await imgToolbar.getByRole("button", { name: "Duplicate selection" }).click();

  await expect.poll(() => saves.length && lastBoard(saves).elements.length, { timeout: 8000 }).toBe(2);
  const afterFirstDup = lastBoard(saves).elements;
  const copy1 = afterFirstDup.find((e) => e.id !== "a")!;
  expect(copy1.x).toBe(24);
  expect(copy1.y).toBe(24);
  expect(copy1.z).toBe(1);

  // Ctrl+D duplicates the newly selected copy again (+24, +24) on top, and Ctrl+Z reverts it.
  await page.keyboard.press("Control+d");
  await expect.poll(() => lastBoard(saves).elements.length, { timeout: 8000 }).toBe(3);
  const copy2 = lastBoard(saves).elements.find((e) => e.id !== "a" && e.id !== copy1.id)!;
  expect(copy2.x).toBe(48);
  expect(copy2.y).toBe(48);
  expect(copy2.z).toBe(2);

  await page.keyboard.press("Control+z");
  await expect.poll(() => lastBoard(saves).elements.length, { timeout: 8000 }).toBe(2);

  // Lasso both element A and the stroke, then Ctrl+D duplicates both together; Ctrl+Z reverts both.
  await loop(page, [at(-40, -40), at(380, -40), at(380, 150), at(-40, 150)]);
  await expect(page.getByRole("toolbar", { name: "Selection" })).toBeVisible();
  await page.keyboard.press("Control+d");
  await expect.poll(() => lastBoard(saves).markup.strokes.length, { timeout: 8000 }).toBe(2);
  expect(lastBoard(saves).elements.length).toBe(4);
  const dupStroke = lastBoard(saves).markup.strokes[1];
  expect(dupStroke.points[0].x).toBe(284);
  expect(dupStroke.points[0].y).toBe(34);

  await page.keyboard.press("Control+z");
  await expect.poll(() => lastBoard(saves).markup.strokes.length, { timeout: 8000 }).toBe(1);
  expect(lastBoard(saves).elements.length).toBe(2);
  expect(errors).toEqual([]);
});

test("an embedded whiteboard supports width & height resize handles that persist into published view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  let noteState: "draft" | "published" = "draft";
  let noteContent = `Before the board.\n\n\`\`\`whiteboard\n${JSON.stringify(board())}\n\`\`\`\n\nAfter the board.`;

  await page.route(/\/api\/notes\/file(\?|$)/, async (route) => {
    const request: Request = route.request();
    if (request.method() === "GET") {
      return route.fulfill({ json: { path: "board.md", frontmatter: { title: "Resized Board", state: noteState }, content: noteContent } });
    }
    const body = request.postDataJSON() as Record<string, unknown>;
    if (typeof body.content === "string") noteContent = body.content;
    if (body.state === "published" || body.state === "draft") noteState = body.state;
    return route.fulfill({ json: { path: "board.md", frontmatter: { title: "Resized Board", state: noteState }, content: noteContent } });
  });
  await page.route(/\/api\/tasks(\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route("**/api/spaces*", (route) =>
    route.fulfill({ json: [{ id: 1, name: "Default", status_flow: null, custom_fields_schema: [], status_colors: {} }] }),
  );
  await page.route("**/api/tree*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/prompts*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/models*", (route) => route.fulfill({ json: [] }));
  await page.route("**/health", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/chat/history*", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { space_id: 1, threads: [], active_id: null } })
      : route.fulfill({ json: route.request().postDataJSON() }),
  );

  await page.goto(`${BASE_URL}/note?space=1&path=board.md`);
  await page.evaluate(() => {
    localStorage.setItem("copilot.chatOpen", "false");
  });
  await page.reload();

  const frame = page.locator("[data-whiteboard-frame]").first();
  const media = frame.locator("[data-whiteboard-media]");
  await expect(frame.locator("[data-whiteboard-stage]")).toBeVisible({ timeout: 10_000 });
  const beforeBox = await media.boundingBox();
  expect(beforeBox).not.toBeNull();

  // Drag right snap-width handle inward to 75%
  await frame.hover();
  const rightHandle = frame.locator('[data-resize-handle="right"]');
  const heightHandle = frame.locator('[data-resize-handle="height"]');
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

  const rhBox = await rightHandle.boundingBox();
  expect(rhBox).not.toBeNull();
  await page.mouse.move(rhBox!.x + rhBox!.width / 2, rhBox!.y + rhBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(rhBox!.x - beforeBox!.width * 0.13, rhBox!.y + rhBox!.height / 2, { steps: 10 });
  await expect(frame.locator(".media-width-label")).toHaveText("75%");
  await page.mouse.up();

  // Drag bottom height handle downward to grow height (~+100px from 520)
  const hhBox = await heightHandle.boundingBox();
  expect(hhBox).not.toBeNull();
  await page.mouse.move(hhBox!.x + hhBox!.width / 2, hhBox!.y + hhBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(hhBox!.x + hhBox!.width / 2, hhBox!.y + 100, { steps: 10 });
  await page.mouse.up();

  // Draw a stroke after resizing to ensure WhiteboardView edits preserve layout
  const stage = await stageBox(page);
  await drag(page, { x: stage.x + 80, y: stage.y + 80 }, { x: stage.x + 200, y: stage.y + 140 });

  await expect.poll(
    () => {
      const m = /```whiteboard\n(.*)\n```/.exec(noteContent);
      if (!m) return null;
      const parsed = JSON.parse(m[1]) as Board;
      return parsed.markup.strokes.length > 0 ? parsed.layout ?? null : null;
    },
    { timeout: 8000 },
  ).toMatchObject({ width: 75 });

  const persisted = JSON.parse(/```whiteboard\n(.*)\n```/.exec(noteContent)![1]) as Board;
  expect(persisted.layout?.width).toBe(75);
  expect(persisted.layout?.height).toBeGreaterThanOrEqual(600);

  // Screenshot: Resized embedded whiteboard in draft note with matching accent resize handles visible on hover
  await frame.scrollIntoViewIfNeeded();
  await frame.hover();
  await expect(heightHandle).toHaveCSS("opacity", "1");
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "phase-20-whiteboard-resize.png"), fullPage: false });

  // Publish & reload -> read-only Published view honors saved width & height and hides resize handles
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.locator("article.note-body")).toBeVisible({ timeout: 10_000 });
  await page.reload();

  const roFrame = page.locator("article.note-body [data-whiteboard-frame]").first();
  const roMedia = roFrame.locator("[data-whiteboard-media]");
  await expect(roFrame.locator("[data-whiteboard-stage]")).toBeVisible({ timeout: 10_000 });
  await expect(roMedia).toHaveAttribute("style", /--media-scale:\s*0\.75/);
  const roBox = await roFrame.locator(".whiteboard-frame").boundingBox();
  expect(roBox).not.toBeNull();
  expect(Math.abs(roBox!.height - persisted.layout!.height!)).toBeLessThanOrEqual(4);
  await expect(roFrame.locator("[data-resize-handle]")).toHaveCount(0);
  expect(errors).toEqual([]);
});
