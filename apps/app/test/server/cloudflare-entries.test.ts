import { join } from "node:path";

import stylex from "@stylexjs/unplugin/vite";
import { bindings } from "cf/config";
import { Miniflare } from "miniflare";
import { expect, it, vi } from "vite-plus/test";

import { paymentsPlugin } from "../../scripts/payments-plugin.ts";
import { sitePlugin } from "../../scripts/site-plugin.ts";
import { BOT_CHECK, EMAIL, PAYMENTS, SIGN_IN } from "../../settings.ts";
import { bundleWorker, MAIN } from "../support/cloudflare-bundle.ts";

vi.setConfig({ testTimeout: 60_000 });

const HOSTING = join(import.meta.dirname, "../../hosting/cloudflare");

// One run of the cron trigger in the real Worker, with every setting empty and no database behind it.
const linesOfOneTick = async (entry: string) => {
  const lines: string[] = [];

  const miniflare = new Miniflare({
    unsafeTriggerHandlers: true,
    handleStructuredLogs: ({ message }) => void lines.push(message),
    workers: [
      {
        config: {
          name: "entry",
          compatibilityDate: "2026-12-17",
          compatibilityFlags: ["nodejs_compat"],
          manifest: {
            mainModule: MAIN,
            modulesRoot: "/",
            modules: await bundleWorker(
              join(HOSTING, entry),
              [sitePlugin("test"), paymentsPlugin(), stylex({ runtimeInjection: false })],
              "0001_init.sql",
            ),
          },
          env: {
            DB: bindings.json({ connectionString: "none" }),
            VERSION: bindings.versionMetadata(),
          },
        },
      },
    ],
  });

  try {
    const answer = await fetch(new URL("/cdn-cgi/local/scheduled", await miniflare.ready));

    await answer.text();
    // The log can arrive after the answer.
    await vi.waitFor(() => expect(lines.join("\n")).toContain("job_outcome"), 10_000);
  } finally {
    // Also waits for the lines that are still on their way.
    await miniflare.dispose();
  }

  return lines.filter((line) => line.includes("job_"));
};

const on = (isOn: boolean, name: string) => (isOn ? [name] : []);

// Each part that is on has to be in the check, or a job could start with half of its settings.
it.each([
  {
    entry: "entry.ts",
    settings: [
      "APP_ORIGIN",
      ...on(BOT_CHECK, "TURNSTILE_SECRET_KEY"),
      ...on(EMAIL !== null, "RESEND_API_KEY"),
      ...on(PAYMENTS !== null, "STRIPE_SECRET_KEY"),
      ...on(SIGN_IN !== null, "AUTH_CLIENT_SECRET"),
    ],
  },
  {
    entry: "e2e-entry.ts",
    settings: [
      "APP_ORIGIN",
      "RESEND_API_KEY",
      "STRIPE_SECRET_KEY",
      ...on(SIGN_IN !== null, "AUTH_CLIENT_SECRET"),
    ],
  },
])("$entry runs no job on a release that is not ready", async ({ entry, settings }) => {
  const lines = await linesOfOneTick(entry);

  expect(lines).toEqual([
    expect.stringContaining('"job_outcome":"not-ready","database":"unreachable"'),
  ]);
  expect(settings.filter((name) => lines[0]?.includes(`${name} is empty`) !== true)).toEqual([]);
});
