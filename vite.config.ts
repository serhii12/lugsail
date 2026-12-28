import { defineConfig } from "vite-plus";

// Lint, format and commit-hook config for the whole repo. Vite+ reads lint and fmt only from
// this root config. Apps keep their own build and test config.
// Oxlint has no "complexity" category. The complexity rules are on by name below.

const AGENT_DIRECTORIES = [".agent/**", ".agents/**", ".claude/**", ".codex/**", ".cursor/**"];

// Only api.ts, telemetry.ts and the site's counter may reach the network from the browser. Every
// other call goes through the typed client, so that it carries the same headers and the same errors.
const NETWORK = "Call the network through src/client/api.ts, with the typed client.";
const NETWORK_GLOBALS = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"];

const NETWORK_PROPERTIES = [
  { object: "navigator", property: "sendBeacon", message: NETWORK },
  ...["window", "globalThis", "self"].flatMap((object) =>
    NETWORK_GLOBALS.map((property) => ({ object, property, message: NETWORK })),
  ),
];

const GENERATED = [
  // only: cloudflare
  "**/.cloudflare/**",
  // end
  "**/node_modules/**",
  "**/dist/**",
  "**/coverage/**",
  "**/*.gen.ts",
  "docs/actions.json",
  "tools/oxlint/anti-slop/**",
];

// What the formatter leaves alone.
const UNFORMATTED = ["pnpm-lock.yaml"];

// only: template
// The official text, as it was published.
UNFORMATTED.push("CODE_OF_CONDUCT.md");
// end

const BASE_UI_IMPORT = {
  group: ["@base-ui/*", "@base-ui/*/**"],
  message: "Only client/ui/ wraps Base UI. Fix: import the part from client/ui/.",
};

// The browser bundle may take types from the server, never server code.
const CLIENT_IMPORTS = {
  paths: [
    { name: "effect", message: "Effect stays on the server. Fix: import the type only." },
    { name: "jose", message: "Tokens never reach the browser." },
  ],
  patterns: [
    {
      group: ["**/server/**"],
      allowTypeImports: true,
      message: "The client may import server types only. Fix: use `import type`.",
    },
    {
      group: ["@cloudflare/*", "cloudflare:*"],
      message: "The APIs of a host do not run in the browser.",
    },
  ],
};

const BROWSER_GLOBAL = "Browser global. The server has none.";

// What must run before a check that reads types.
const TYPES: string[] = [];

// only: cloudflare
TYPES.push("check:types");
// end

// What the hook runs before it checks. Only when the file is missing, as in a new project: the hook sees
// edits that are not staged, and they must not change what a commit is checked against.
const MISSING_TYPES: string[] = [];

// only: cloudflare
MISSING_TYPES.push("test -f apps/app/.cloudflare/types/index.d.ts || vp run -r types");
// end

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
      { name: "languages", specifier: "./tools/oxlint/languages/index.ts" },
      { name: "layers", specifier: "./tools/oxlint/layers/index.ts" },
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

      "layers/imports": "error",
      "eslint/no-restricted-imports": ["error", { patterns: [BASE_UI_IMPORT] }],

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
        // The host keeps what the console gets. Only the wide-event writer may write it.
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
          "layers/text-length": "error",
        },
      },
      {
        files: ["**/src/client/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            { ...CLIENT_IMPORTS, patterns: [...CLIENT_IMPORTS.patterns, BASE_UI_IMPORT] },
          ],
        },
      },
      {
        // Whatever draws a page or an email. Server logs and action descriptions stay English.
        files: ["**/src/client/**", "**/src/**/*.tsx"],
        rules: { "languages/no-literal-text": "error" },
      },
      {
        files: ["**/src/client/ui/**"],
        rules: { "eslint/no-restricted-imports": ["error", CLIENT_IMPORTS] },
      },
      {
        files: ["**/src/client/**", "**/src/site/**"],
        rules: {
          "eslint/no-restricted-globals": [
            "error",
            ...NETWORK_GLOBALS.map((name) => ({ name, message: NETWORK })),
          ],
          "eslint/no-restricted-properties": ["error", ...NETWORK_PROPERTIES],
        },
      },
      {
        files: [
          "**/src/client/api.ts",
          "**/src/client/telemetry.ts",
          "**/src/site/internal/view.ts",
        ],
        rules: { "eslint/no-restricted-globals": "off", "eslint/no-restricted-properties": "off" },
      },
      {
        // Test suites, helpers and fakes (an in-process IdP) are long by nature.
        files: ["**/*.test.ts", "**/*.test.tsx", "**/test/**", "**/src/server/e2e/**"],
        rules: { "eslint/max-lines-per-function": "off", "eslint/max-nested-callbacks": "off" },
      },
      // only: d1
      {
        // The local D1 is a plain object or a proxy of Miniflare, so nothing calls a constructor.
        files: ["**/test/**", "**/database/d1/**"],
        rules: { "typescript/no-unsafe-class-instance-assignment": "off" },
      },
      // end
      {
        // Command-line scripts print their result. Playwright code logs inside the page.
        files: [
          "**/scripts/**",
          // only: cloudflare
          "**/database/*/cloudflare/deploy.ts",
          // end
          "**/hosting/*/{check-image,deploy-*,main,migrate}.ts",
          "**/e2e/*.spec.ts",
        ],
        rules: { "eslint/no-console": ["error", { allow: ["log", "error"] }] },
      },
    ],
  },

  fmt: {
    printWidth: 100,
    sortImports: {},
    sortPackageJson: true,
    ignorePatterns: [...AGENT_DIRECTORIES, ...GENERATED, ...UNFORMATTED],
  },

  // `vp run check` starts `check:all`, which runs every task below at once. The script goes
  // through `vp exec`, because a nested `vp run` is inlined and loses `--log grouped`.
  run: {
    // A failure never hides another one. The exit code is still non-zero.
    bail: false,
    // No cache: a check must never pass on a stale result.
    cache: false,
    tasks: {
      // only: cloudflare
      // Env and runtime types come from cloudflare.config.ts. Lint and tsc need them first.
      "check:types": "vp run -r types",
      // end
      "staged:types": { command: MISSING_TYPES },
      "check:format": "vp fmt --check .",
      "check:lint": { command: "vp lint", dependsOn: TYPES },
      "check:tsc": { command: "vp run -r typecheck", dependsOn: TYPES },
      "check:effect": { command: "vp run -r effect", dependsOn: TYPES },
      "check:react": { command: "vp run -r doctor", dependsOn: TYPES },
      "check:test": { command: "vp run -r test", dependsOn: TYPES },
      "check:messages": "node apps/app/scripts/messages.ts --check",
      "check:migrations": "node apps/app/scripts/check-migrations.ts",
      "check:docs": "node apps/app/scripts/check-docs.ts",
      "check:knip": { command: "knip", dependsOn: TYPES },
      "check:static-all": {
        command: [],
        dependsOn: [
          "check:format",
          "check:lint",
          "check:tsc",
          "check:effect",
          "check:react",
          "check:messages",
          "check:migrations",
          "check:docs",
          "check:knip",
        ],
      },
      "check:all": {
        command: [],
        dependsOn: ["check:static-all", "check:test"],
      },
    },
  },

  // `vp config` installs the hook. Every commit gets the same check as CI, on staged files.
  staged: { "*": "vp check --fix" },
});
