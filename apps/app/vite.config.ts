// Build, dev server and tests for the app: one Worker (API) and one client (SPA), one origin.
// The Cloudflare plugin reads cloudflare.config.ts, so the Worker settings live in one place.
import { cloudflare } from "@cloudflare/vite-plugin";
import babel from "@rolldown/plugin-babel";
import stylex from "@stylexjs/unplugin/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, type PluginOption } from "vite-plus";

import { newestMigration } from "#database/migrations";

import { localStatePath } from "./database/adapter.ts";
import { cronPlugin } from "./scripts/cron-plugin.ts";
import { messagesPlugin } from "./scripts/messages-plugin.ts";
import { paymentsPlugin } from "./scripts/payments-plugin.ts";
import { settingsPlugin } from "./scripts/settings-plugin.ts";
import { sitePlugin } from "./scripts/site-plugin.ts";

const clientPlugins = (mode: string): PluginOption[] => [
  // Generates src/client/routeTree.gen.ts and splits each route into its own chunk.
  // Paths and code style come from tsr.config.json, which the plugin reads first.
  tanstackRouter({ target: "react", autoCodeSplitting: true }),
  // runtimeInjection off: every style compiles to one static CSS file (no inline styles,
  // so the CSP needs no 'unsafe-inline').
  stylex({
    useCSSLayers: true,
    dev: mode === "dev",
    runtimeInjection: false,
  }),
  react(),
  // React Compiler 1.0: memoization at build time. No hand-written useMemo or useCallback.
  babel({ presets: [reactCompilerPreset()] }),
];

const SERVER_TESTS = "test/{server,lint}/**/*.test.ts";
const CLIENT_TESTS = "test/client/**/*.test.{ts,tsx}";

// A change to any of these can affect every test. With --changed, they rerun everything.
// File globs, in the form the Vitest docs use. A trailing /** would match only paths
// inside a folder of that name, so **/vite.config.*/** never matched vite.config.ts.
const EVERY_TEST_TRIGGERS = [
  "**/package.json",
  "**/pnpm-lock.yaml",
  "**/pnpm-workspace.yaml",
  "**/vitest.config.*",
  "**/vite.config.*",
  "**/cloudflare.config.ts",
  "**/tsconfig*.json",
  "**/tsr.config.json",
  "**/knip.json",
  "**/mise.toml",
  "**/.node-version",
  "**/.github/workflows/**",
  // only: postgres
  "**/compose.yaml",
  "**/local-roles.sql",
  // end
  "**/adapter.json",
  "**/migrations/**",
  // Tests reach these through a child process, which the import graph does not show.
  "**/database/**",
  "**/messages/**",
  "**/docs/**",
  "**/README.md",
  "**/AGENTS.md",
  "**/scripts/**",
  "**/tools/**",
  "**/src/client/styles/tokens.stylex.ts",
  "**/src/server/business/*/*.ts",
  "**/src/server/e2e/**",
  "**/src/server/foundation/cloudflare-tracing.ts",
  "**/test/support/traced-worker.ts",
  "**/public/**",
  "**/index.html",
];

export default defineConfig(({ command, mode }) => {
  if (command === "build" && mode === "dev") {
    throw new Error("The dev mode signs anyone in, so it is never built. Use production or e2e.");
  }

  return {
    plugins: [
      // A test run only reads the generated file, so that the check still sees a stale one.
      mode === "test" ? null : messagesPlugin(),
      [settingsPlugin(), cronPlugin(mode)],
      sitePlugin(mode),
      paymentsPlugin(),
      ...clientPlugins(mode),
      // Tests run in Node and happy-dom, with no Worker.
      ...(mode === "test"
        ? []
        : [cloudflare({ persistState: { path: localStatePath(mode === "e2e" ? "e2e" : "dev") } })]),
    ],
    define: { NEWEST_MIGRATION: JSON.stringify(newestMigration()) },
    build: {
      // The bundle budget script reads this manifest.
      manifest: true,
    },
    test: {
      forceRerunTriggers: EVERY_TEST_TRIGGERS,
      projects: [
        { extends: true, test: { name: "server", include: [SERVER_TESTS], environment: "node" } },
        {
          extends: true,
          test: { name: "react-dom", include: [CLIENT_TESTS], environment: "happy-dom" },
        },
      ],
    },
  };
});
