import { defineConfig } from "vite-plus";

// Lint, format and commit-hook config for the whole repo. Vite+ reads lint and fmt only from
// this root config. Apps keep their own build and test config.
// Oxlint has no "complexity" category. The complexity rules are on by name below.

const AGENT_DIRECTORIES = [".agent/**", ".agents/**", ".claude/**", ".codex/**", ".cursor/**"];

const GENERATED = [
  "**/.cloudflare/**",
  "**/node_modules/**",
  "**/dist/**",
  "**/coverage/**",
  "**/routeTree.gen.ts",
  "tools/oxlint/anti-slop/**",
];

const BROWSER_GLOBAL = "Browser global. The server runs in a Worker.";

// Import fences. A later override replaces the options of an earlier one, so each layer
// lists every fence that applies to it.
const NO_STORES = {
  group: ["**/stores/**"],
  message: "Only app/run-effect.ts, the e2e entry and tests pick a store. Fix: use the contract.",
};

const NO_HTTP = {
  group: ["**/app/**", "**/api/**", "effect/http", "effect/http-api", "hono", "hono/*"],
  message: "business/ must not import HTTP code. Fix: move the HTTP part to app/.",
};

const NO_PROJECT_CODE = {
  regex: String.raw`^\.\./`,
  message: "foundation/ imports nothing from the project. Fix: pass the value in.",
};

export default defineConfig({
  lint: {
    ignorePatterns: [...AGENT_DIRECTORIES, ...GENERATED],
    plugins: ["typescript", "unicorn", "oxc", "import", "promise", "vitest", "react", "jsx-a11y"],
    categories: { correctness: "error", suspicious: "error", perf: "error" },
    // Type-aware rules plus full type checking in the same pass.
    options: { typeAware: true, typeCheck: true },
    jsPlugins: [
      { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
      { name: "anti-slop-effect", specifier: "./tools/oxlint/anti-slop/effect/index.ts" },
    ],
    rules: {
      // Complexity limits.
      "eslint/complexity": ["error", { max: 10 }],
      "eslint/max-depth": ["error", { max: 3 }],
      "eslint/max-lines": ["error", { max: 300, skipBlankLines: true, skipComments: true }],
      "eslint/max-lines-per-function": [
        "error",
        { max: 60, skipBlankLines: true, skipComments: true },
      ],
      "eslint/max-nested-callbacks": ["error", { max: 3 }],
      "eslint/max-params": ["error", { max: 4 }],

      "typescript/no-explicit-any": "error",
      "typescript/no-floating-promises": "error",
      "typescript/no-misused-promises": "error",
      "typescript/consistent-type-imports": "error",
      "import/no-cycle": "error",
      // Side-effect imports are for stylesheets only.
      "import/no-unassigned-import": ["error", { allow: ["**/*.css"] }],
      // The automatic JSX runtime (React 17+) needs no React import.
      "react/react-in-jsx-scope": "off",
      // Only the wide-event module writes logs. See the override below.
      "eslint/no-console": "error",

      "oxc/no-accumulating-spread": "error",
      "anti-slop/no-array-filter-map": "error",
      "anti-slop/no-reduce-accumulator-copy": "error",
      "anti-slop/no-chained-type-assertions": "error",
      "anti-slop/no-conditional-empty-object-spread": "error",
      "anti-slop/no-known-value-widening": "error",
      "anti-slop/no-module-mocking": "error",
      "anti-slop/no-object-parameters": "error",
      "anti-slop/no-reflect-apply": "error",
      "anti-slop/no-reflect-get": "error",
      "anti-slop/no-runtime-typeof": "error",
      "anti-slop/no-shape-in-symbol-names": "error",
      "anti-slop/no-unknown-parameters": "error",
      "anti-slop/no-unknown-returns": "error",
      "anti-slop/no-unknown-type-aliases": "error",
      "anti-slop/no-unsafe-dictionary-type": "error",
      "anti-slop/no-widen-then-assert": "error",
      "anti-slop/require-readable-spacing": "error",
      "anti-slop/require-safety-comment-for-type-assertion": "error",

      "anti-slop-effect/no-manual-effect-error-tag": "error",
      "anti-slop-effect/no-manual-tag-comparison": "error",
      "anti-slop-effect/no-manual-tagged-construction": "error",
      "anti-slop-effect/no-service-constructor-imports": "error",
      "anti-slop-effect/prefer-effect-match": "error",
    },
    overrides: [
      {
        // Workers Logs read console output. Only the wide-event writer may write it.
        files: ["**/foundation/telemetry.ts"],
        rules: { "eslint/no-console": ["error", { allow: ["log", "error"] }] },
      },
      {
        // Server code must not touch browser globals.
        files: ["**/src/server/**"],
        rules: {
          "eslint/no-restricted-globals": [
            "error",
            { name: "window", message: BROWSER_GLOBAL },
            { name: "document", message: BROWSER_GLOBAL },
            { name: "localStorage", message: BROWSER_GLOBAL },
            { name: "sessionStorage", message: BROWSER_GLOBAL },
          ],
        },
      },
      {
        // Stores are wired in one place, so business code depends on the contract only.
        files: ["**/src/server/**"],
        rules: { "eslint/no-restricted-imports": ["error", { patterns: [NO_STORES] }] },
      },
      {
        files: ["**/src/server/business/**"],
        rules: { "eslint/no-restricted-imports": ["error", { patterns: [NO_HTTP, NO_STORES] }] },
      },
      {
        files: ["**/src/server/foundation/**"],
        rules: { "eslint/no-restricted-imports": ["error", { patterns: [NO_PROJECT_CODE] }] },
      },
      {
        // The composition file and the e2e entry are the two places that pick stores.
        files: ["**/src/server/app/run-effect.ts", "**/src/server/e2e/entry.ts"],
        rules: { "eslint/no-restricted-imports": "off" },
      },
      {
        // The browser bundle may take types from the server, never server code.
        files: ["**/src/client/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              paths: [
                {
                  name: "effect",
                  message: "Effect stays on the server. Fix: import the type only.",
                },
                { name: "jose", message: "Tokens never reach the browser." },
              ],
              patterns: [
                NO_STORES,
                {
                  group: ["**/server/**"],
                  allowTypeImports: true,
                  message: "The client may import server types only. Fix: use `import type`.",
                },
                {
                  group: ["@cloudflare/*", "cloudflare:*"],
                  message: "Workers APIs do not run in the browser.",
                },
              ],
            },
          ],
        },
      },
      {
        // Test suites, helpers and fakes (an in-process IdP) are long by nature.
        files: ["**/*.test.ts", "**/*.test.tsx", "**/test/**", "**/src/server/e2e/**"],
        rules: { "eslint/max-lines-per-function": "off", "eslint/max-nested-callbacks": "off" },
      },
      {
        // Miniflare hands out the real D1 binding as a proxy, so nothing calls a constructor.
        files: ["**/test/**"],
        rules: { "typescript/no-unsafe-class-instance-assignment": "off" },
      },
      {
        // Command-line scripts print their result. Playwright code logs inside the page.
        files: ["**/scripts/**", "**/e2e/*.spec.ts"],
        rules: { "eslint/no-console": ["error", { allow: ["log", "error"] }] },
      },
    ],
  },

  fmt: {
    printWidth: 100,
    sortImports: {},
    sortPackageJson: true,
    ignorePatterns: [...AGENT_DIRECTORIES, ...GENERATED, "pnpm-lock.yaml"],
  },

  // `vp run check` starts `check:all`, which runs every task below at once. The script goes
  // through `vp exec`, because a nested `vp run` is inlined and loses `--log grouped`.
  run: {
    // A failure never hides another one. The exit code is still non-zero.
    bail: false,
    // No cache: a check must never pass on a stale result.
    cache: false,
    tasks: {
      // Env and runtime types come from cloudflare.config.ts. Lint and tsc need them first.
      "check:types": "vp run -r types",
      "check:static": { command: "vp check", dependsOn: ["check:types"] },
      "check:tsc": { command: "vp run -r typecheck", dependsOn: ["check:types"] },
      "check:effect": { command: "vp run -r effect", dependsOn: ["check:types"] },
      "check:test": { command: "vp run -r test", dependsOn: ["check:types"] },
      "check:migrations": "bash scripts/check-migrations.sh apps/app/migrations",
      "check:knip": { command: "knip", dependsOn: ["check:types"] },
      "check:all": {
        command: [],
        dependsOn: [
          "check:static",
          "check:tsc",
          "check:effect",
          "check:test",
          "check:migrations",
          "check:knip",
        ],
      },
    },
  },

  // `vp config` installs the hook. Every commit gets the same check as CI, on staged files.
  staged: { "*": "vp check --fix" },
});
