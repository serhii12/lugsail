import babel from "@rolldown/plugin-babel";
import stylex from "@stylexjs/unplugin/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, type PluginOption } from "vite-plus";

import { newestMigration } from "#database/migrations";
import { host } from "#hosting/build";

import { modeOf } from "./hosting/modes.ts";
import { messagesPlugin } from "./scripts/messages-plugin.ts";
import { paymentsPlugin } from "./scripts/payments-plugin.ts";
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
const RERUN_ALL = [
  "**/package.json",
  "**/pnpm-lock.yaml",
  "**/pnpm-workspace.yaml",
  "**/vitest.config.*",
  "**/vite.config.*",
  // only: cloudflare
  "**/cloudflare.config.ts",
  // end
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
  // only: cloudflare
  "**/src/server/foundation/cloudflare-tracing.ts",
  // end
  // only: cloudflare
  "**/test/support/cloudflare-traced-worker.ts",
  // end
  // only: own-server
  "**/own-server/**",
  "**/config/deploy.yml",
  "**/.kamal/**",
  "**/Dockerfile",
  // end
  "**/hosting/**",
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
      sitePlugin(mode),
      paymentsPlugin(),
      ...clientPlugins(mode),
      // Tests run in Node and happy-dom, with no host.
      ...(mode === "test" ? [] : host.pluginsFor(modeOf(mode))),
    ],
    // For the readiness check: a release is ready only when this migration ran.
    define: { NEWEST_MIGRATION: JSON.stringify(newestMigration()) },
    build: {
      // The bundle budget script reads this manifest.
      manifest: true,
    },
    test: {
      forceRerunTriggers: RERUN_ALL,
      projects: [
        {
          extends: true,
          test: {
            name: "server",
            include: [SERVER_TESTS],
            environment: "node",
            setupFiles: ["test/support/connection-limit.ts"],
          },
        },
        {
          extends: true,
          test: { name: "react-dom", include: [CLIENT_TESTS], environment: "happy-dom" },
        },
      ],
    },
  };
});
