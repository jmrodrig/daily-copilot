/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect, test, type Page } from "@playwright/test";

import { localFileCalls, Mock, mockApi } from "./fixtures";
import { calls, dialog, shot } from "./helpers";

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
const BOOKLET = "C7801/Design/Stability booklet.md";

async function boot(page: Page, url: string, mock = new Mock()) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mockApi(page, mock);
  await page.goto(url);
  return { mock, errors };
}

const sheet = (page: Page) => dialog(page, "Share to Daily Co-Pilot");

/** Parks a share in the inbox the way the service worker does, and returns the address that opens it. */
async function park(page: Page, payload: { title?: string; text?: string; url?: string; files: { name: string; type: string; b64: string }[] }, id = "share-1") {
  await page.evaluate(
    async ([p, shareId]) => {
      const files = await Promise.all(
        (p as any).files.map(async (f: any) => {
          const bytes = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
          const blob = new Blob([bytes], { type: f.type });
          return { name: f.name, type: f.type, size: blob.size, blob };
        }),
      );
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("copilot-share-inbox", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("items", { keyPath: "id" });
        open.onsuccess = () => {
          const tx = open.result.transaction("items", "readwrite");
          tx.objectStore("items").put({ id: shareId, createdAt: Date.now(), title: (p as any).title, text: (p as any).text, url: (p as any).url, files });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
        open.onerror = () => reject(open.error);
      });
    },
    [payload, id] as const,
  );
  return `/m/?share=${id}`;
}

const inboxCount = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("copilot-share-inbox", 1);
        open.onsuccess = () => {
          const req = open.result.transaction("items").objectStore("items").count();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        };
        open.onerror = () => reject(open.error);
      }),
  );

test.describe("Share target: a link", () => {
  test("?url= opens the sheet with the page title fetched; Create Note & Save writes a draft with the link, tags and comment, then opens it", async ({ page }) => {
    const { mock, errors } = await boot(page, "/m/?url=https%3A%2F%2Fwww.iso.org%2Fstandard%2F12217-1.html&title=ISO%2012217-1");
    const s = sheet(page);
    await expect(s).toBeVisible();
    // The link, its fetched title and the badge.
    const preview = s.getByTestId("share-preview");
    await expect(preview).toContainText("Steel supplier — plates");
    await expect(preview).toContainText("iso.org/standard/12217-1.html");
    await expect(preview).toContainText("title fetched");
    expect(calls(mock, "GET", /^\/api\/url-metadata\?url=https%3A%2F%2Fwww\.iso\.org/)).toHaveLength(1);
    // Create new note is the mode; the title is the page's; the folder is the first project's Notes-in.
    await expect(s.getByRole("tab", { name: "Create new note" })).toHaveAttribute("aria-selected", "true");
    await expect(s.getByRole("textbox", { name: "Note title" })).toHaveValue("Steel supplier — plates");
    await expect(s.getByRole("button", { name: /Folder: C7801\/Notes-in/ })).toBeVisible();
    await expect(s.getByRole("button", { name: /Space: Naval Architecture/ })).toBeVisible();

    // The address no longer carries the share: a reload shows no sheet.
    expect(new URL(page.url()).search).toBe("");

    // Tags, with autocomplete from the space's tags.
    const tag = s.getByRole("textbox", { name: "Add tag" });
    await tag.fill("stab");
    await s.getByRole("option", { name: "#stability" }).click();
    await tag.fill("iso");
    await tag.press("Enter");
    await expect(s.getByRole("button", { name: "Remove tag stability" })).toBeVisible();
    await expect(s.getByRole("button", { name: "Remove tag iso" })).toBeVisible();
    await s.getByRole("textbox", { name: "Comment" }).fill("Check the freeboard clause.");
    for (const el of [s.getByRole("button", { name: "Cancel" }), s.getByRole("tab", { name: "Create new note" }), s.getByRole("button", { name: /Folder:/ }), s.getByRole("button", { name: "Create Note & Save" })]) {
      expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    }
    expect(await s.getByRole("textbox", { name: "Comment" }).evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
    await shot(page, "m3-07-share-link-new-note");

    await s.getByRole("button", { name: "Create Note & Save" }).click();
    await expect(s).toHaveCount(0);
    const created = calls(mock, "POST", /^\/api\/notes$/);
    expect(created).toHaveLength(1);
    expect(created[0].body).toMatchObject({ space_id: 1, path: "C7801/Notes-in/Steel supplier — plates", title: "Steel supplier — plates" });
    const put = mock.puts[mock.puts.length - 1];
    expect(put).toMatchObject({ space_id: 1, path: "C7801/Notes-in/Steel supplier — plates.md", tags: ["stability", "iso"], state: "draft" });
    expect(put.content).toContain("Check the freeboard clause.");
    expect(put.content).toContain('[Steel supplier — plates](https://www.iso.org/standard/12217-1.html "ref:url")');
    expect(put.content.indexOf("Check the freeboard")).toBeLessThan(put.content.indexOf("[Steel supplier"));
    // The saved note opens (a draft, so in the editor).
    await expect(page.locator("[data-testid=note-editor]:visible")).toBeVisible();
    await expect(page.locator("[data-testid=note-editor]:visible").getByLabel("Title")).toHaveValue("Steel supplier — plates");
    expect(calls(mock, "POST", /\/api\/notes\/image/)).toHaveLength(0);
    expect(errors).toEqual([]);

    // Consumed: reloading does not bring the sheet back.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
    await expect(s).toHaveCount(0);
  });

  test("a link in the shared text is found; a title that is taken is refused and the sheet stays", async ({ page }) => {
    const { mock } = await boot(page, "/m/?title=Capture_20261101&text=Look%20at%20this%20https%3A%2F%2Fexample.com%2Fplates%20for%20the%20keel");
    const s = sheet(page);
    await expect(s.getByTestId("share-preview")).toContainText("example.com/plates");
    await expect(s.getByTestId("share-preview")).toContainText("Look at this");
    expect(calls(mock, "GET", /^\/api\/url-metadata\?url=https%3A%2F%2Fexample\.com%2Fplates/)).toHaveLength(1);
    // The page title wins over the shared title; set the taken name by hand.
    await s.getByRole("textbox", { name: "Note title" }).fill("Capture_20261101");
    await s.getByRole("button", { name: "Create Note & Save" }).click();
    await expect(s.getByRole("alert")).toContainText("A note with that name already exists in this folder");
    await expect(s).toBeVisible();
    await shot(page, "m3-07b-share-title-conflict");
    expect(mock.puts).toHaveLength(0);
    // Another title saves.
    await s.getByRole("textbox", { name: "Note title" }).fill("Plates link");
    await s.getByRole("button", { name: "Create Note & Save" }).click();
    await expect(s).toHaveCount(0);
    expect(mock.notes["C7801/Notes-in/Plates link.md"]).toBeDefined();
  });

  test("a server path is plain text: never fetched for metadata, never opened, and saved as text", async ({ page }) => {
    const { mock } = await boot(page, "/m/?text=" + encodeURIComponent("Y:\\Projects\\C7801\\Drawings\\GA rev C.pdf") + "&title=GA%20drawing");
    const s = sheet(page);
    const path = s.getByTestId("share-preview").locator(".inert-path");
    await expect(path).toHaveText("Y:\\Projects\\C7801\\Drawings\\GA rev C.pdf");
    await expect(s.getByTestId("share-preview")).not.toContainText("title fetched");
    await page.waitForTimeout(300);
    expect(calls(mock, "GET", /\/api\/url-metadata/)).toHaveLength(0);
    // Tapping it does nothing: no link, no request.
    await path.click();
    expect(localFileCalls(mock)).toHaveLength(0);
    await expect(s.getByRole("textbox", { name: "Note title" })).toHaveValue("GA drawing");
    await s.getByRole("button", { name: "Create Note & Save" }).click();
    await expect(s).toHaveCount(0);
    const put = mock.puts[mock.puts.length - 1];
    expect(put.content).toContain("Y:\\Projects\\C7801\\Drawings\\GA rev C.pdf");
    expect(put.content).not.toContain("ref:url");
    expect(calls(mock, "GET", /\/api\/url-metadata/)).toHaveLength(0);
    expect(localFileCalls(mock)).toHaveLength(0);
  });

  test("a file: link in the url param is also inert", async ({ page }) => {
    const { mock } = await boot(page, "/m/?url=" + encodeURIComponent("file:///Y:/Projects/C7801/spec.pdf"));
    const s = sheet(page);
    await expect(s.getByTestId("share-preview").locator(".inert-path")).toHaveText("file:///Y:/Projects/C7801/spec.pdf");
    await page.waitForTimeout(300);
    expect(calls(mock, "GET", /\/api\/url-metadata/)).toHaveLength(0);
  });

  test("Cancel closes the sheet and saves nothing; an unknown share id says so", async ({ page }) => {
    const { mock } = await boot(page, "/m/?url=https%3A%2F%2Fexample.com%2Fa");
    const s = sheet(page);
    await expect(s).toBeVisible();
    await s.getByRole("button", { name: "Cancel" }).click();
    await expect(s).toHaveCount(0);
    expect(calls(mock, "POST", /\/api\/notes/)).toHaveLength(0);
    expect(mock.puts).toHaveLength(0);

    await page.goto("/m/?share=does-not-exist");
    await expect(page.getByTestId("toast")).toContainText("no longer available");
    await expect(sheet(page)).toHaveCount(0);
    expect(new URL(page.url()).search).toBe("");
  });
});

test.describe("Share target: photos and a PDF", () => {
  const payload = {
    title: "Hull photos",
    files: [
      { name: "IMG_2041.png", type: "image/png", b64: PNG_B64 },
      { name: "IMG_2042.png", type: "image/png", b64: PNG_B64 },
      { name: "spec.pdf", type: "application/pdf", b64: btoa("%PDF-1.4\n%%EOF") },
    ],
  };

  test("from the inbox: a thumbnail strip with names and sizes, remove one, append to an existing note with a timestamped section", async ({ page }) => {
    const created: string[] = [];
    const revoked: string[] = [];
    await page.addInitScript(() => {
      const w = window as any;
      w.__urls = { created: [] as string[], revoked: [] as string[] };
      const c = URL.createObjectURL.bind(URL);
      const r = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (o: Blob | MediaSource) => {
        const u = c(o);
        w.__urls.created.push(u);
        return u;
      };
      URL.revokeObjectURL = (u: string) => {
        w.__urls.revoked.push(u);
        r(u);
      };
    });
    const { mock, errors } = await boot(page, "/m/");
    await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
    const address = await park(page, payload);
    await page.goto(address);
    const s = sheet(page);
    await expect(s).toBeVisible();
    expect(await inboxCount(page)).toBe(0);
    expect(new URL(page.url()).search).toBe("");

    const files = s.getByTestId("share-file");
    await expect(files).toHaveCount(3);
    await expect(files.nth(0)).toContainText("IMG_2041");
    await expect(files.nth(0).getByRole("img", { name: "IMG_2041.png" })).toBeVisible();
    await expect(files.nth(2)).toContainText("spec");
    await expect(s.getByTestId("share-preview")).toContainText("3 files will be uploaded to content/.assets/");
    const x = (await s.getByRole("button", { name: "Remove spec.pdf" }).boundingBox())!;
    expect(x.width).toBeGreaterThanOrEqual(43.5);
    expect(x.height).toBeGreaterThanOrEqual(43.5);

    // Take the PDF out.
    await s.getByRole("button", { name: "Remove spec.pdf" }).click();
    await expect(files).toHaveCount(2);
    await expect(s.getByTestId("share-preview")).toContainText("2 files will be uploaded");

    // Add to an existing note.
    await s.getByRole("tab", { name: "Add to existing note" }).click();
    await expect(s.getByRole("tab", { name: "Add to existing note" })).toHaveAttribute("aria-selected", "true");
    await expect(s.getByRole("button", { name: /Folder:/ })).toHaveCount(0);
    await expect(s.getByRole("button", { name: "Append to Note" })).toBeDisabled();
    await s.getByRole("searchbox", { name: "Find a note" }).fill("stab");
    const row = s.getByRole("option", { name: /Stability booklet/ });
    await expect(row).toContainText("C7801 / Design");
    await expect(row).toContainText("draft");
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(55.5);
    await row.click();
    await expect(row).toHaveAttribute("aria-selected", "true");
    await s.getByRole("textbox", { name: "Comment" }).fill("Hull photos from the yard walk.");
    await expect(s.getByRole("button", { name: "Append to Note" })).toBeEnabled();
    await shot(page, "m3-08-share-images-append");

    mock.requests.length = 0;
    await s.getByRole("button", { name: "Append to Note" }).click();
    await expect(s).toHaveCount(0);
    // Two uploads (the removed PDF was never sent), the note read, then written with only its content.
    expect(calls(mock, "POST", /^\/api\/notes\/image$/)).toHaveLength(2);
    expect(calls(mock, "GET", /^\/api\/notes\/file\?.*Stability/)).not.toHaveLength(0);
    const put = mock.puts[mock.puts.length - 1];
    expect(put).toMatchObject({ space_id: 1, path: BOOKLET });
    expect(Object.keys(put).sort()).toEqual(["content", "path", "space_id"]);
    expect(put.content.startsWith("Freeboard check, **draft**.\n\n### Shared · ")).toBe(true);
    expect(put.content).toMatch(/### Shared · \d{4}-\d{2}-\d{2} \d{2}:\d{2}\n\nHull photos from the yard walk\.\n\n!\[IMG_2041\]\(\/api\/notes\/image\/uploaded\.svg\?space_id=1\)\n\n!\[IMG_2042\]\(\/api\/notes\/image\/uploaded\.svg\?space_id=1\)\n$/);
    // The note keeps its own state and title.
    expect(mock.notes[BOOKLET].frontmatter.state).toBe("draft");
    expect(mock.notes[BOOKLET].frontmatter.title).toBe("Stability booklet — freeboard check");
    await expect(page.locator("[data-testid=note-editor]:visible")).toBeVisible();
    expect(errors).toEqual([]);

    // Every preview's object URL was let go.
    const urls = await page.evaluate(() => (window as any).__urls);
    created.push(...urls.created);
    revoked.push(...urls.revoked);
    expect(created.length).toBeGreaterThan(0);
    for (const u of created) expect(revoked).toContain(u);
  });

  test("new note from photos: files go to the assets first, images embed and a PDF is a link", async ({ page }) => {
    const { mock } = await boot(page, "/m/");
    const address = await park(page, payload, "share-2");
    await page.goto(address);
    const s = sheet(page);
    await expect(s.getByTestId("share-file")).toHaveCount(3);
    await expect(s.getByRole("textbox", { name: "Note title" })).toHaveValue("Hull photos");
    await s.getByRole("button", { name: "Create Note & Save" }).click();
    await expect(s).toHaveCount(0);
    expect(calls(mock, "POST", /^\/api\/notes\/image$/)).toHaveLength(3);
    const put = mock.puts[mock.puts.length - 1];
    expect(put.path).toBe("C7801/Notes-in/Hull photos.md");
    expect(put.content).toContain("![IMG_2041](/api/notes/image/uploaded.svg?space_id=1)");
    expect(put.content).toContain("[spec.pdf](/api/notes/image/uploaded.svg?space_id=1)");
    expect(put.content).not.toContain("![spec]");
  });

  test("an upload that fails keeps the sheet open with the reason, and a second try saves", async ({ page }) => {
    const { mock } = await boot(page, "/m/");
    await page.goto(await park(page, { files: [{ name: "IMG_1.png", type: "image/png", b64: PNG_B64 }] }, "share-3"));
    const s = sheet(page);
    await expect(s.getByTestId("share-file")).toHaveCount(1);
    await page.route("**/api/notes/image", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "storage full" }) }));
    await s.getByRole("button", { name: "Create Note & Save" }).click();
    await expect(s.getByRole("alert")).toContainText("storage full");
    await expect(s).toBeVisible();
    expect(mock.puts).toHaveLength(0);
    await page.unroute("**/api/notes/image");
    await s.getByRole("button", { name: "Create Note & Save" }).click();
    await expect(s).toHaveCount(0);
    expect(mock.notes["C7801/Notes-in/IMG_1.md"]).toBeDefined();
  });
});

test.describe("Share target: the installed app", () => {
  test("the build's manifest registers the share target, and its worker answers the POST", async ({ page, request }) => {
    const manifest = await (await request.get("/m/manifest.webmanifest")).json();
    expect(manifest.share_target).toEqual({
      action: "/m/share",
      method: "POST",
      enctype: "multipart/form-data",
      params: { title: "title", text: "text", url: "url", files: [{ name: "files", accept: ["image/*", "application/pdf", "text/*"] }] },
    });
    expect(manifest.scope).toBe("/m/");
    const sw = await (await request.get("/m/sw.js")).text();
    expect(sw).toContain("/share");
    expect(sw).toContain("copilot-share-inbox");
    // Classic-worker safe: no imports or import.meta left in the bundle.
    expect(sw).not.toMatch(/^\s*(import|export)\s/m);
    expect(sw).not.toContain("import.meta");
  });

  test.describe("with the service worker running", () => {
    test.use({ serviceWorkers: "allow" });

    test("a multipart POST to /m/share becomes ?share=<id> and the sheet", async ({ page }) => {
      const mock = new Mock();
      await mockApi(page, mock);
      await page.goto("/m/");
      await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
      // Installed, activated and in control of this page.
      await expect
        .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration("/m/"))?.active?.state === "activated" && !!navigator.serviceWorker.controller), { timeout: 15000 })
        .toBe(true);
      // What Android does: a form post with the shared fields and files.
      await page.evaluate((b64) => {
          const form = document.createElement("form");
          form.method = "POST";
          form.action = "/m/share";
          form.enctype = "multipart/form-data";
          for (const [name, value] of [
            ["title", "Plates supplier"],
            ["text", "Quote attached"],
            ["url", "https://example.com/plates"],
          ]) {
            const input = document.createElement("input");
            input.name = name;
            input.value = value;
            form.append(input);
          }
          const file = document.createElement("input");
          file.type = "file";
          file.name = "files";
          const dt = new DataTransfer();
          dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "quote.png", { type: "image/png" }));
          file.files = dt.files;
          form.append(file);
          document.body.append(form);
          form.submit();
        }, PNG_B64);
      const s = sheet(page);
      await expect(s).toBeVisible({ timeout: 15000 });
      await expect(s.getByTestId("share-preview")).toContainText("example.com/plates");
      await expect(s.getByTestId("share-preview")).toContainText("Quote attached");
      await expect(s.getByTestId("share-file")).toHaveCount(1);
      await expect(s.getByTestId("share-file")).toContainText("quote");
      expect(new URL(page.url()).search).toBe("");
      expect(calls(mock, "POST", /\/share/)).toHaveLength(0);
    });
  });
});
