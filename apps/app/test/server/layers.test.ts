import plugin from "../../../../tools/oxlint/layers/index.ts";
import { CHECKOUTS, OTHER_APP, ruleTester } from "../lint/rule-tester.ts";

const from = (path: string, code: string) => ({
  code,
  cwd: "/repo",
  filename: `/repo/apps/app/${path}`,
  languageOptions: { parserOptions: { lang: "ts" as const } },
});

const refused = (messageId: string, path: string, code: string) => ({
  ...from(path, code),
  errors: [{ messageId }],
});

const PRIVATE_FROM_TEST =
  'import { a } from "../../src/server/business/auth/internal/stores/sql.ts";';

const FOUNDATION = "src/server/foundation/x.ts";
const LANGUAGE = "src/language/x.ts";
const BINDING = "database/any/binding.ts";
const FEATURE = "src/server/business/auth/internal/service.ts";
const NESTED = `src/client/apps/x/${FEATURE}`;

const REFUSED_IN_EVERY_CHECKOUT = [
  ["host", FEATURE, 'import { a } from "../../../../../hosting/cloudflare/state.ts";'],
  ["operator", FEATURE, 'import { a } from "../operator.ts";'],
  ["operator", FEATURE, 'import { a } from "../../../../../hosting/operator.ts";'],
  ["jobStore", FEATURE, 'import { JobStore } from "../../jobs/store.ts";'],
  ["startJob", FEATURE, 'import { startJob } from "../../jobs/start/sql.ts";'],
  ["foundation", FOUNDATION, 'import { a } from "../business/auth/auth.ts";'],
  ["language", LANGUAGE, 'import { a } from "../server/foundation/ids.ts";'],
  ["http", FEATURE, 'import { a } from "../../../app/problem.ts";'],
  ["private", FEATURE, 'import { a } from "../../orders/internal/ready.ts";'],
  ["tracing", BINDING, 'import { tracing } from "cloudflare:workers";'],
  ["computed", FEATURE, "const a = import(path);"],
  ["glob", FEATURE, 'import.meta.glob("../x/*.ts");'],
] as const;

ruleTester().run("layers/imports", plugin.rules["imports"]!, {
  valid: [
    from(FOUNDATION, 'import { a } from "./crypto.ts";'),
    from(FOUNDATION, 'import { Effect } from "effect";'),
    from(FEATURE, 'import { a } from "../../../foundation/crypto.ts";'),
    from(LANGUAGE, 'const a = import("../../messages/en.json");'),
    from(FEATURE, 'import { a } from "./stores/memory.ts";'),
    from(
      "database/any/composition.ts",
      'import { a } from "../../src/server/business/auth/internal/stores/sql.ts";',
    ),
    from(
      "test/server/x.test.ts",
      'import { a } from "../../src/server/business/auth/internal/stores/sql.ts";',
    ),
    from("scripts/x.ts", "const a = import(path);"),
    from("test/server/x.test.ts", "const a = import(path);"),
    from("scripts/x.ts", 'import.meta.glob("../src/*.ts");'),
    from("src/client/x.ts", "const a = import.meta.env;"),
    from(NESTED, 'import { a } from "../../../app/problem.ts";'),
    from(NESTED, 'import { a } from "../../orders/internal/ready.ts";'),
    ...[...CHECKOUTS, OTHER_APP].flatMap((place) => [
      { ...from("", "const a = import(path);"), ...place("scripts/x.ts") },
      { ...from("", PRIVATE_FROM_TEST), ...place("test/server/x.test.ts") },
    ]),
    from("hosting/cloudflare/entry.ts", 'import { tracing } from "cloudflare:workers";'),
    from("database/any/binding.ts", 'import { env } from "cloudflare:workers";'),
    from("src/server/app/env.ts", 'import type { HostEnv } from "../../../hosting/host.ts";'),
    from(
      "src/server/business/orders/internal/stores/sql.ts",
      'import { startJob } from "../../../jobs/start/sql.ts";',
    ),
    from("src/server/app/jobs.ts", 'import { a } from "../business/jobs/store.ts";'),
    from("hosting/operator.ts", 'import { a } from "../src/server/business/auth/operator.ts";'),
    from("hosting/operator.ts", 'import { a } from "../src/server/business/jobs/operator.ts";'),
    from("hosting/operator.ts", 'import { a } from "../src/server/business/orders/operator.ts";'),
    from(
      "hosting/operator.ts",
      'import type { JobStore } from "../src/server/business/jobs/store.ts";',
    ),
    from(
      "test/server/x.test.ts",
      'import { a } from "../../src/server/business/auth/operator.ts";',
    ),
    from("hosting/cloudflare/operator.ts", 'import { a } from "../operator.ts";'),
    // only: own-server
    from("hosting/own-server/main.ts", 'import { a } from "../operator.ts";'),
    // end
    from("database/any/operator.ts", 'import type { A } from "../../hosting/operator.ts";'),
    from("src/server/business/orders/orders.ts", 'import type { NewJob } from "../jobs/jobs.ts";'),
  ],
  invalid: [
    ...[...CHECKOUTS, OTHER_APP].flatMap((place) =>
      REFUSED_IN_EVERY_CHECKOUT.map(([messageId, path, code]) =>
        Object.assign(refused(messageId, path, code), place(path)),
      ),
    ),
    refused("tracing", BINDING, 'import { tracing as t } from "cloudflare:workers";'),
    refused("tracing", BINDING, 'import * as workers from "cloudflare:workers";'),
    ...[
      "cloudflare:workers",
      "@cloudflare/vite-plugin",
      "cf/config",
      "@hono/node-server/serve-static",
      "#hosting/build",
      "../../../hosting/cloudflare/state.ts",
      "node:child_process",
      "child_process",
      "node:module",
      "module",
    ].map((source) => refused("host", "src/server/app/x.ts", `import { a } from "${source}";`)),
    refused(
      "startJob",
      "src/server/business/orders/internal/ready.ts",
      'import { startJob } from "../../jobs/start/sql.ts";',
    ),
    refused(
      "startJob",
      "src/server/business/orders/internal/stores/other.ts",
      'import { startJob } from "../../../jobs/start/sql.ts";',
    ),
    refused(
      "jobStore",
      "src/server/business/orders/internal/ready.ts",
      'import { JobStore } from "../../jobs/store.ts";',
    ),
    refused(
      "jobStore",
      "src/server/app/routes/orders.ts",
      'import { JobStore } from "../../business/jobs/store.ts";',
    ),
    refused(
      "jobStore",
      "hosting/host.ts",
      'import type { JobStore } from "../src/server/business/jobs/store.ts";',
    ),
    refused(
      "jobStore",
      "hosting/cloudflare/operator.ts",
      'import { JobStore } from "../../src/server/business/jobs/store.ts";',
    ),
    ...[
      ["src/server/app/jobs.ts", "../business/jobs/operator.ts"],
      ["src/server/app/routes/jobs.ts", "../../business/jobs/operator.ts"],
      ["src/server/app/routes/orders.ts", "../../business/orders/operator.ts"],
      ["src/server/business/jobs/internal/ready.ts", "../operator.ts"],
      ["src/server/business/orders/internal/ready.ts", "../../jobs/operator.ts"],
      ["src/server/e2e/x.ts", "../business/jobs/operator.ts"],
      ["hosting/host.ts", "../src/server/business/jobs/operator.ts"],
      ["hosting/cloudflare/entry.ts", "../../src/server/business/jobs/operator.ts"],
      ["src/server/app/routes/auth.ts", "../../business/auth/operator.ts"],
      ["src/server/business/auth/internal/ready.ts", "../operator.ts"],
      ["src/server/e2e/x.ts", "../business/auth/operator.ts"],
      ["scripts/x.ts", "../src/server/business/auth/operator.ts"],
      ["database/any/x.ts", "../../src/server/business/auth/operator.ts"],
      ["src/server/app/x.ts", "../../../hosting/operator.ts"],
      ["hosting/host.ts", "../src/server/business/auth/operator.ts"],
      ["hosting/host.ts", "./operator.ts"],
      ["hosting/cloudflare/entry.ts", "../../src/server/business/auth/operator.ts"],
      ["hosting/cloudflare/entry.ts", "../operator.ts"],
      // only: own-server
      ["hosting/own-server/server.ts", "../../src/server/business/auth/operator.ts"],
      ["hosting/own-server/server.ts", "../operator.ts"],
      // end
    ].map(([path = "", source]) => refused("operator", path, `import { a } from "${source}";`)),
    refused("foundation", FOUNDATION, 'import { a } from "../business/auth/auth.ts";'),
    refused("foundation", FOUNDATION, 'import { a } from "./../business/auth/auth.ts";'),
    refused("foundation", FOUNDATION, 'export * from "./deep/../../app/app.ts";'),
    refused("foundation", FOUNDATION, 'const a = import("./../app/app.ts");'),
    refused("foundation", FOUNDATION, 'type A = import("../app/env.ts").AppEnv;'),
    refused("foundation", FOUNDATION, 'import { a } from "#database/composition";'),
    refused("language", LANGUAGE, 'import { a } from "../server/foundation/ids.ts";'),
    refused("backticks", FOUNDATION, "const a = import(`../business/auth/auth.ts`);"),
    refused("backticks", "src/client/x.ts", "const a = import(`effect`);"),
    ...[
      "import(path)",
      "import(pathOf())",
      'import("../business/" + name)',
      "import(`../business/${name}.ts`)",
      'import("../business/auth/auth.ts" as string)',
    ].flatMap((code) =>
      [FOUNDATION, "src/client/x.ts", "hosting/host.ts", "database/any/x.ts", "vite.config.ts"].map(
        (path) => refused("computed", path, `${code};`),
      ),
    ),
    ...["src/client/x.ts", "src/server/app/x.ts", "hosting/host.ts", "database/any/x.ts"].flatMap(
      (path) =>
        [
          'import.meta.glob("../x/*.ts");',
          'import.meta["glob"]("../x/*.ts", { eager: true });',
        ].map((code) => refused("glob", path, code)),
    ),
    refused("http", FEATURE, 'import { Hono } from "hono";'),
    refused("http", FEATURE, 'import { a } from "./../../../app/problem.ts";'),
    refused(
      "private",
      "scripts/x.ts",
      'import { a } from "../src/server/business/auth/internal/stores/sql.ts";',
    ),
    refused(
      "private",
      "vite.config.ts",
      'import { a } from "./src/server/business/auth/internal/stores/sql.ts";',
    ),
    refused(
      "private",
      "src/client/x.ts",
      'import type { A } from "../server/business/auth/internal/stores/sql.ts";',
    ),
    refused("private", "src/server/app/x.ts", 'import { a } from "../../site/internal/draw.ts";'),
    refused(
      "private",
      "src/server/business/idempotency/x.ts",
      'export { a } from "../auth/internal/stores/sql.ts";',
    ),
  ],
});

const TEXT = "src/server/business/x/x.ts";

ruleTester().run("layers/text-length", plugin.rules["text-length"]!, {
  valid: [
    from(TEXT, "Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(80));"),
    from(TEXT, "Schema.Array(Schema.String).check(Schema.isMaxLength(50));"),
    from(TEXT, "Schema.NonEmptyArray(Name).check(Schema.isBetweenLength(2, 5));"),
  ],
  invalid: [
    refused("units", TEXT, "Schema.String.check(Schema.isMaxLength(80));"),
    refused("units", TEXT, "Schema.String.check(Schema.isMinLength(2));"),
    refused("units", TEXT, "Name.check(Schema.isPattern(/a/u), Schema.isBetweenLength(1, 9));"),
    refused("units", TEXT, "Schema.Array(Schema.String.check(Schema.isMaxLength(9)));"),
  ],
});
