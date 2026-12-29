import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

const BACKEND = "http://127.0.0.1:8000";
// Capacitor (Milestone 4) serves the built app from the WebView's own origin, so its assets are relative.
const native = !!process.env.VITE_CAPACITOR;

export default defineConfig({
  base: native ? "./" : "/m/",
  plugins: [
    react(),
    VitePWA({
      // A hand-written worker (src/sw.ts): the precached shell, plus the Web Share Target that receives OS shares.
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      registerType: "autoUpdate",
      devOptions: { enabled: true, type: "module" },
      includeAssets: ["favicon.ico", "favicon.svg", "apple-touch-icon.png"],
      injectManifest: {
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        // Fonts (IBM Plex, KaTeX) are bundled, so the shell works offline.
        globPatterns: ["**/*.{js,css,html,ico,png,svg,woff,woff2}"],
      },
      manifest: {
        id: "/m/",
        name: "Daily Co-Pilot Companion",
        short_name: "Co-Pilot",
        start_url: "/m/",
        scope: "/m/",
        display: "standalone",
        theme_color: "#0F171C",
        background_color: "#0C1216",
        // Android lists the app in its share sheet; shares land on /m/share (the service worker), then the app.
        share_target: {
          action: "/m/share",
          method: "POST",
          enctype: "multipart/form-data",
          params: {
            title: "title",
            text: "text",
            url: "url",
            files: [{ name: "files", accept: ["image/*", "application/pdf", "text/*"] }],
          },
        },
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
    }),
  ],
  server: {
    port: 5174,
    strictPort: true,
    host: true,
    allowedHosts: true,
    // The backend serves its routes under /api, except /health which lives at the root.
    proxy: { "/api": BACKEND, "/health": BACKEND },
  },
});
