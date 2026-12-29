/// <reference lib="webworker" />
import { clientsClaim } from "workbox-core";
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";

import { putSharedPayload, type SharedFile } from "./lib/shareInbox";

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: { url: string; revision: string | null }[] };

// The app shell, precached (fonts included), so Notes, Tasks and Co-Pilot's chrome open offline.
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

self.skipWaiting();
clientsClaim();

registerRoute(
  new NavigationRoute(createHandlerBoundToURL(`${import.meta.env.BASE_URL}index.html`), {
    // The API and the share endpoint are never answered with the app shell.
    denylist: [/^\/api/, /^\/health/, /^\/m\/share(\/|$)/],
  }),
);

/**
 * The Web Share Target: the OS posts the shared title, text, link and files to /m/share (multipart). The worker parks them
 * in IndexedDB and answers with a redirect to the app, which opens its share sheet from `?share=<id>`. Nothing is uploaded
 * here: that happens when the user taps Save, so a share sent offline is not lost.
 */
registerRoute(
  ({ url, request }) => request.method === "POST" && url.pathname.endsWith("/share"),
  async ({ request }) => {
    try {
      const form = await request.formData();
      const str = (key: string) => {
        const v = form.get(key);
        return typeof v === "string" && v.trim() ? v : undefined;
      };
      const files: SharedFile[] = form
        .getAll("files")
        .filter((v): v is File => typeof v !== "string" && v.size > 0)
        .map((f) => ({ name: f.name || "shared-file", type: f.type, size: f.size, blob: f }));
      const id = await putSharedPayload({ title: str("title"), text: str("text"), url: str("url"), files });
      return Response.redirect(`${self.registration.scope}?share=${encodeURIComponent(id)}`, 303);
    } catch {
      // Whatever went wrong, the user still lands in the app rather than on an error page.
      return Response.redirect(self.registration.scope, 303);
    }
  },
  "POST",
);
