import { test, expect, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOTS_DIR = path.resolve(__dirname, "../screenshots");
const IMAGE_URL = "/api/notes/image/1/drawing.png";
const NOTE_PATH = "C7801/bulkhead.md";

/** Build a crisp technical-blueprint PNG (no external deps) so the rendered note and screenshot look sharp. */
function makeTechnicalDrawingPng(width = 640, height = 300): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  const setPixel = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const offset = y * (width * 4 + 1) + 1 + x * 4;
    raw[offset] = r;
    raw[offset + 1] = g;
    raw[offset + 2] = b;
    raw[offset + 3] = a;
  };
  const fillRect = (x0: number, y0: number, w: number, h: number, r: number, g: number, b: number) => {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) setPixel(x, y, r, g, b);
    }
  };

  // Dark slate surface (#131B21) with subtle engineering grid (#1D2A33)
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter type None
    for (let x = 0; x < width; x++) {
      const grid = x % 32 === 0 || y % 32 === 0;
      setPixel(x, y, grid ? 29 : 19, grid ? 42 : 27, grid ? 51 : 33);
    }
  }
  // Outer drawing border (#2F3E48)
  fillRect(16, 16, width - 32, 2, 47, 62, 72);
  fillRect(16, height - 18, width - 32, 2, 47, 62, 72);
  fillRect(16, 16, 2, height - 32, 47, 62, 72);
  fillRect(width - 18, 16, 2, height - 32, 47, 62, 72);
  // Bulkhead plate & secondary stiffener section (#6CB6EA ocean blue + #E8EEF1 plate line)
  fillRect(96, 146, 448, 8, 232, 238, 241);
  fillRect(184, 72, 10, 156, 108, 182, 234);
  fillRect(438, 72, 10, 156, 108, 182, 234);
  // Lapping bracket & brass dimension callout (#F2B544)
  fillRect(194, 114, 128, 32, 242, 181, 68);
  fillRect(198, 118, 120, 24, 19, 27, 33);
  fillRect(194, 96, 128, 2, 242, 181, 68);
  fillRect(194, 90, 2, 14, 242, 181, 68);
  fillRect(320, 90, 2, 14, 242, 181, 68);

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const typeBuf = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const DRAWING_PNG = makeTechnicalDrawingPng();

type NotePutPayload = { space_id: number; path: string; content?: string; title?: string; state?: string };

async function openDraftNote(page: Page, initialContent: string) {
  const errors: string[] = [];
  const savedPayloads: NotePutPayload[] = [];
  let currentContent = initialContent;

  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.route("**/api/spaces*", (route) => {
    if (route.request().url().includes("/tags")) return route.fulfill({ json: [] });
    return route.fulfill({
      json: [{ id: 1, name: "Naval Architecture", status_flow: null, custom_fields_schema: [], status_colors: {} }],
    });
  });
  await page.route("**/api/tree*", (route) =>
    route.fulfill({
      json: {
        space_id: 1,
        content: {
          name: "",
          path: "",
          is_project: false,
          is_reference: false,
          project_id: null,
          notes: [],
          folders: [
            {
              name: "C7801",
              path: "C7801",
              is_project: true,
              is_reference: false,
              project_id: 1,
              folders: [],
              notes: [{ path: NOTE_PATH, title: "Chainlocker Bulkhead Details" }],
            },
          ],
        },
        templates: [],
      },
    }),
  );
  await page.route("**/api/tasks*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/projects*", (route) => route.fulfill({ json: [{ id: 1, space_id: 1, name: "C7801", color: "#6CB6EA" }] }));
  await page.route("**/api/views*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/notes/recent*", (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/notes(\?|$)/, (route) =>
    route.fulfill({ json: [{ path: NOTE_PATH, title: "Chainlocker Bulkhead Details" }] }),
  );
  await page.route("**/api/models*", (route) => route.fulfill({ json: ["gemini-2.5-pro"] }));
  await page.route("**/api/prompts*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/people*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/triage*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/voice/recording/status*", (route) => route.fulfill({ json: { active: false } }));
  await page.route("**/api/chat/history*", (route) => route.fulfill({ json: { space_id: 1, threads: [], active_id: null } }));
  await page.route("**/health", (route) => route.fulfill({ json: { chat_model: "gemini-2.5-pro" } }));

  await page.route("**/api/notes/image/1/drawing.png.markup.json*", (route) =>
    route.fulfill({ json: { strokes: [], comments: [] } }),
  );
  await page.route("**/api/notes/image/1/drawing.png/markup*", (route) =>
    route.fulfill({ json: { strokes: [], comments: [] } }),
  );
  await page.route("**/api/notes/image/1/drawing.png", (route) =>
    route.fulfill({ contentType: "image/png", body: DRAWING_PNG }),
  );

  await page.route("**/api/notes/file*", (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as NotePutPayload;
      savedPayloads.push(body);
      if (typeof body.content === "string") currentContent = body.content;
      return route.fulfill({
        json: {
          path: NOTE_PATH,
          frontmatter: { state: body.state ?? "draft", title: body.title ?? "Chainlocker Bulkhead Details" },
          content: currentContent,
        },
      });
    }
    return route.fulfill({
      json: {
        path: NOTE_PATH,
        frontmatter: { state: "draft", title: "Chainlocker Bulkhead Details" },
        content: currentContent,
      },
    });
  });

  await page.goto(`http://localhost:5173/note?space=1&path=${encodeURIComponent(NOTE_PATH)}`);
  await expect(page.getByRole("img", { name: "Chainlocker bulkhead" })).toBeVisible();
  return { errors, savedPayloads };
}

async function selectionRange(page: Page) {
  return page.getByRole("textbox", { name: "Image caption" }).evaluate((el) => {
    const input = el as HTMLInputElement;
    return { start: input.selectionStart, end: input.selectionEnd, value: input.value };
  });
}

test("prepending at index 0 of an existing image caption preserves caret position and saves markdown", async ({ page }) => {
  const { errors, savedPayloads } = await openDraftNote(
    page,
    `Bulkhead scantling review:\n\n![Chainlocker bulkhead](${IMAGE_URL} "Lapping distance?")\n`,
  );

  const caption = page.getByRole("textbox", { name: "Image caption" });
  await expect(caption).toBeVisible();
  await expect(caption).toHaveValue("Lapping distance?");

  // Click the caption, move caret to index 0, and prepend "Secondary " character by character.
  await caption.click();
  await page.keyboard.press("Home");
  expect(await selectionRange(page)).toEqual({ start: 0, end: 0, value: "Lapping distance?" });

  await caption.pressSequentially("Secondary ");

  await expect(caption).toHaveValue("Secondary Lapping distance?");
  expect(await selectionRange(page)).toEqual({ start: 10, end: 10, value: "Secondary Lapping distance?" });

  // Verify Ctrl+S from inside the caption input saves immediately with the updated title in markdown.
  const saveReq = page.waitForRequest(
    (req) => req.url().includes("/api/notes/file") && req.method() === "PUT",
  );
  await page.keyboard.press("Control+s");
  await saveReq;
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  expect(savedPayloads.length).toBeGreaterThan(0);
  const lastSaved = savedPayloads[savedPayloads.length - 1];
  expect(lastSaved.content).toContain(`![Chainlocker bulkhead](${IMAGE_URL} "Secondary Lapping distance?")`);

  // Caret remains at index 10 after saving and caption retains centered italic styling.
  expect(await selectionRange(page)).toEqual({ start: 10, end: 10, value: "Secondary Lapping distance?" });
  const styles = await caption.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { textAlign: cs.textAlign, fontStyle: cs.fontStyle, fontSize: cs.fontSize };
  });
  expect(styles).toEqual({ textAlign: "center", fontStyle: "italic", fontSize: "14px" });

  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "image-caption-prepend-edit.png") });
  expect(errors).toEqual([]);
});

test("editing and deleting in the middle of a caption keeps caret accurate and syncs on ProseMirror undo", async ({ page }) => {
  const { errors } = await openDraftNote(
    page,
    `Bulkhead scantling review:\n\n![Chainlocker bulkhead](${IMAGE_URL} "Secondary Lapping distance?")\n`,
  );

  const caption = page.getByRole("textbox", { name: "Image caption" });
  await expect(caption).toHaveValue("Secondary Lapping distance?");

  // Place caret right before "distance" (index 18).
  await caption.click();
  await page.keyboard.press("Home");
  for (let i = 0; i < "Secondary Lapping ".length; i++) {
    await page.keyboard.press("ArrowRight");
  }
  expect(await selectionRange(page)).toEqual({ start: 18, end: 18, value: "Secondary Lapping distance?" });

  // Type "lap " in the middle: each character must land at the caret without jumping to the end.
  await caption.pressSequentially("lap ");
  await expect(caption).toHaveValue("Secondary Lapping lap distance?");
  expect(await selectionRange(page)).toEqual({ start: 22, end: 22, value: "Secondary Lapping lap distance?" });

  // Delete two characters with Backspace from the middle: caret steps back one index at a time.
  await page.keyboard.press("Backspace");
  expect(await selectionRange(page)).toEqual({ start: 21, end: 21, value: "Secondary Lapping lapdistance?" });
  await page.keyboard.press("Backspace");
  expect(await selectionRange(page)).toEqual({ start: 20, end: 20, value: "Secondary Lapping ladistance?" });

  // Blur caption, focus `.note-body`, and undo via ProseMirror (Ctrl+Z): caption input must sync with undone title.
  await caption.blur();
  await page.locator(".note-body p").first().click();
  await page.keyboard.press("Control+z");

  // ProseMirror history groups rapid edits, so undo reverts the title; confirm caption matches the undone node attr.
  await expect(caption).not.toHaveValue("Secondary Lapping ladistance?");
  const docTitle = await page.evaluate(() => {
    const editor = (document.querySelector(".ProseMirror") as unknown as { editor?: { getJSON: () => unknown } }).editor;
    const json = JSON.stringify(editor?.getJSON() ?? {});
    const match = /"title":("[^"]*"|null)/.exec(json);
    return match ? JSON.parse(match[1]) : null;
  });
  await expect(caption).toHaveValue(docTitle ?? "");
  await expect(caption).toHaveValue("Secondary Lapping distance?");
  expect(errors).toEqual([]);
});

test("adding a caption from an untitled image, prepending, and clearing omits the empty title on save", async ({ page }) => {
  const { errors, savedPayloads } = await openDraftNote(
    page,
    `Bulkhead scantling review:\n\n![Chainlocker bulkhead](${IMAGE_URL})\n`,
  );

  const img = page.getByRole("img", { name: "Chainlocker bulkhead" });
  const caption = page.getByRole("textbox", { name: "Image caption" });

  // Untitled image hides the caption input until selected.
  await expect(caption).toHaveCount(0);

  // Select the image so the "Add a caption" input appears.
  await img.click();
  await expect(caption).toBeVisible();
  await expect(caption).toHaveAttribute("placeholder", "Add a caption");
  await expect(caption).toHaveValue("");

  // Type an initial caption, then prepend at index 0.
  await caption.click();
  await caption.pressSequentially("Frame 14");
  expect(await selectionRange(page)).toEqual({ start: 8, end: 8, value: "Frame 14" });

  await page.keyboard.press("Home");
  expect(await selectionRange(page)).toEqual({ start: 0, end: 0, value: "Frame 14" });
  await caption.pressSequentially("Bulkhead ");
  expect(await selectionRange(page)).toEqual({ start: 9, end: 9, value: "Bulkhead Frame 14" });

  // Save the newly added caption first so clearing it is a dirty change that persists to the backend.
  const addSaveReq = page.waitForRequest(
    (req) => req.url().includes("/api/notes/file") && req.method() === "PUT",
  );
  await page.keyboard.press("Control+s");
  await addSaveReq;
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  expect(savedPayloads[savedPayloads.length - 1].content).toContain(
    `![Chainlocker bulkhead](${IMAGE_URL} "Bulkhead Frame 14")`,
  );

  // Select all and clear with Backspace, then save and verify markdown omits the empty title.
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Backspace");
  await expect(caption).toBeVisible();
  await expect(caption).toHaveValue("");

  const clearSaveReq = page.waitForRequest(
    (req) => req.url().includes("/api/notes/file") && req.method() === "PUT",
  );
  await page.keyboard.press("Control+s");
  await clearSaveReq;
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  const lastSaved = savedPayloads[savedPayloads.length - 1];
  expect(lastSaved.content).toContain(`![Chainlocker bulkhead](${IMAGE_URL})`);
  expect(lastSaved.content).not.toContain('""');
  expect(lastSaved.content).not.toContain("Bulkhead Frame 14");

  // Moving focus away from the empty caption hides the input cleanly.
  await page.locator(".note-body p").first().click();
  await expect(caption).toHaveCount(0);
  expect(errors).toEqual([]);
});
