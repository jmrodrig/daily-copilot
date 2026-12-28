import { defineConfig, devices } from "@playwright/test";

// The built app (`npm run build`) served by `vite preview` on the PWA's own port, with the API mocked per test
// (tests/fixtures.ts): the suite needs neither the backend nor the dev servers.
export default defineConfig({
  testDir: "./tests",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:5174",
    ...devices["Pixel 7"],
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    // Service workers would answer fetches before page.route sees them.
    serviceWorkers: "block",
    colorScheme: "dark",
  },
  webServer: {
    command: "npx vite preview --host 127.0.0.1 --port 5174 --strictPort",
    url: "http://127.0.0.1:5174/m/",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
