import { defineConfig, devices } from "@playwright/test";

// Browser tests against the built server in e2e mode: real assets, real headers (CSP),
// real cookies and database, a fake IdP. One Chromium, so CI stays fast.
import { host } from "#hosting/build";

const PORT = 4173;
const BUILD = process.env["E2E_PREBUILT"] === "1" ? "" : "vp build --mode e2e && ";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: process.env["CI"] !== undefined,
  retries: process.env["CI"] === undefined ? 0 : 1,
  // One worker in CI, as the Playwright CI guide recommends. All tests share one database,
  // and a small runner gains little from parallel browsers. Locally: the default, half the cores.
  workers: process.env["CI"] === undefined ? "50%" : 1,
  reporter: process.env["CI"] === undefined ? "list" : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `node scripts/database.ts prepare e2e && ${BUILD}${host.startCommand(PORT)}`,
    url: `http://localhost:${PORT}/api/health/ready`,
    reuseExistingServer: process.env["CI"] === undefined,
    timeout: 120_000,
  },
});
