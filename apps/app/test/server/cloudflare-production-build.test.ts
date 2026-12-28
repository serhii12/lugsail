import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { bindings } from "cf/config";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { edgeRules, fateOf } from "../../hosting/cloudflare/edge.ts";
import { PAYMENTS, SIGN_IN } from "../../settings.ts";
import { activeDatabase } from "../support/adapter.ts";
import { MCP_CLIENT_MARKS } from "../support/mcp-client-marks.ts";
import { postTo } from "../support/mcp.ts";

// Real builds: about 3 seconds here, and many times that on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const APP_DIR = join(import.meta.dirname, "../..");

// Text of the fake identity provider, and of a post for the browser tests, that a minifier keeps.
const CODE = [
  "/__e2e",
  "fake-idp-key",
  "opaque-access-token",
  "make_local_report",
  "invalid_idempotent_request",
  "Checkout with play money",
  "buy_local_print",
  "Which inks stay dark",
];

const SETTINGS = ["idp.e2e", "e2e-client-secret"];

// Text of the code that talks to Stripe.
const STRIPE = ["stripe-signature", "checkout/sessions", "stripe-version", "amount_total"];

const MARKERS = [...CODE, ...SETTINGS];

const FILES = [
  "src",
  "database",
  "hosting",
  "messages",
  "migrations",
  "scripts",
  "e2e/content",
  "app-shell.html",
  "package.json",
  "tsconfig.json",
  "tsr.config.json",
  "vite.config.ts",
  "cloudflare.config.ts",
  "settings.ts",
];

// Read here, so that a mistake in how the app finds it cannot hide itself.
const NEWEST = readdirSync(join(APP_DIR, "migrations", activeDatabase))
  .toSorted((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
  .at(-1);

let copy: string;

// What a product adds for its visitors. Neither has to be there.
const SHIPPED = ["public", "content"];

const copyShipped = (from: string): void => {
  for (const folder of SHIPPED.filter((name) => existsSync(join(from, name)))) {
    cpSync(join(from, folder), join(copy, folder), { recursive: true });
  }
};

// A copy, so a build here does not replace the output that another task reads.
beforeAll(() => {
  copy = mkdtempSync(join(tmpdir(), "production-build-"));

  for (const file of FILES) {
    cpSync(join(APP_DIR, file), join(copy, file), { recursive: true });
  }

  copyShipped(APP_DIR);
  symlinkSync(join(APP_DIR, "node_modules"), join(copy, "node_modules"));
});

afterAll(() => {
  rmSync(copy, { recursive: true, force: true });
});

const run = (command: string, ...args: ReadonlyArray<string>) => {
  const { status, stdout, stderr } = spawnSync(
    join(APP_DIR, "node_modules/.bin", command),
    [...args],
    {
      cwd: copy,
      encoding: "utf8",
      env: {
        ...process.env,
        AUTH_CLIENT_SECRET: "planted-secret",
        CLOUDFLARE_API_BASE_URL: "http://127.0.0.1:1/client/v4",
        CLOUDFLARE_API_TOKEN: "test-token",
        CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      },
    },
  );

  return { status, output: stdout + stderr };
};

const build = (mode: string) => {
  rmSync(join(copy, ".cloudflare/output"), { recursive: true, force: true });

  const result = run("vp", "build", "--mode", mode);

  const files = globSync(join(copy, ".cloudflare/output/**/*.{js,json,html,map}")).map(
    (file) => [file, readFileSync(file, "utf8")] as const,
  );

  return {
    ...result,
    found: (text: string) => files.some(([, code]) => code.includes(text)),
    // A source map also holds the files that the build read and left out.
    ships: (text: string) =>
      files.some(([file, code]) => !file.endsWith(".map") && code.includes(text)),
  };
};

// Files that begin with a dot too.
const filesIn = (folder: string): ReadonlyArray<string> =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .flatMap((entry) =>
          entry.isFile() ? [relative(folder, join(entry.parentPath, entry.name))] : [],
        )
        .toSorted()
    : [];

const builtFiles = () => filesIn(join(copy, ".cloudflare/output/v1/workers/default/assets"));

// Cloudflare serves a page with no .html, and leads its other address there:
// https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/
const addressesOf = (name: string): ReadonlyArray<string> =>
  name.endsWith(".html")
    ? [`/${name}`, `/${name}`.replace(/(?<=\/)index\.html$|\.html$/u, "")]
    : [`/${name}`];

const stoppedIn = (names: ReadonlyArray<string>): ReadonlyArray<string> => {
  const host = "app.example.com";

  const rules = edgeRules(
    { name: "harbor", domains: [host] },
    { challengeCountries: ["SG"], challengeNetworks: [64_496] },
  );

  return names
    .flatMap(addressesOf)
    .filter((path) => fateOf(rules, { host, path, userAgent: "Browser" }).kind !== "passes");
};

describe("the dev mode", () => {
  it("is never built", () => {
    const { status, output, found } = build("dev");

    expect(status).not.toBe(0);
    expect(output).toContain("The dev mode signs anyone in, so it is never built.");
    expect(found("fake-idp-key")).toBe(false);
  });
});

describe("the e2e mode", () => {
  it("has the fake identity provider, and no command uploads it", () => {
    const { status, output, found } = build("e2e");

    expect({ status, output }).toMatchObject({ status: 0 });
    expect(CODE.filter((marker) => !found(marker))).toEqual([]);
    expect(SETTINGS.filter(found)).toEqual(SIGN_IN === null ? [] : SETTINGS);

    const uploads = [
      run("cf", "deploy", "--dry-run", "--prebuilt"),
      run("cf", "workers", "versions", "create", "--dry-run", "--prebuilt"),
      // Its dry run reads no build, so this is a real run against an address where nothing listens.
      run("cf", "previews", "deploy", "--mode", "e2e", "--preview-name", "test"),
    ];

    for (const upload of uploads) {
      expect(upload.status).not.toBe(0);
      expect(upload.output).toContain("this mode signs anyone in");
    }
  });
});

describe("an unknown mode", () => {
  it.each(["prod", "development", "Production"])("%s builds and deploys nothing", (mode) => {
    const { status, output, found } = build(mode);

    expect(status).not.toBe(0);
    expect(output).toContain(`Unknown mode "${mode}". Use production, dev or e2e.`);
    expect(found("fake-idp-key")).toBe(false);
  });

  it("stops cf deploy", () => {
    expect(run("cf", "deploy", "--dry-run", "--mode", "prod").status).not.toBe(0);
  });
});

describe("a production build", () => {
  it("has no fake identity provider and no secret of the build machine, and can be deployed", () => {
    const { status, output, found, ships } = build("production");

    expect({ status, output }).toMatchObject({ status: 0 });
    expect([...MARKERS, "planted-secret"].filter(found)).toEqual([]);
    expect([...STRIPE, ...MCP_CLIENT_MARKS].filter(ships)).toEqual(PAYMENTS === null ? [] : STRIPE);
    expect(found("AUTH_CLIENT_SECRET")).toBe(true);
    expect(found(NEWEST ?? "no migration")).toBe(true);

    const flags = ["--mode", "production", "--prebuilt", "--no-provision"];

    expect(run("cf", "deploy", "--dry-run", ...flags).status).toBe(0);
  });

  it("has no address that a rule at the edge stops, but for one that no page asks for", () => {
    const { status, output } = build("production");
    const names = builtFiles();

    expect({ status, output }).toMatchObject({ status: 0 });
    expect(names.filter((name) => /^assets\/.+\.js$/u.test(name)).length).toBeGreaterThan(5);
    // Every file that this app has in public/ is asked too.
    expect(filesIn(join(APP_DIR, "public")).filter((name) => !names.includes(name))).toEqual([]);
    expect(names.flatMap(addressesOf)).toEqual(
      expect.arrayContaining(["/", "/app-shell", "/404", "/robots.txt"]),
    );
    expect(stoppedIn(names)).toEqual(["/.vite/manifest.json"]);
  });

  it("ships what is in public/, and names a file there that a rule stops", () => {
    const folder = mkdtempSync(join(tmpdir(), "public-files-"));

    try {
      mkdirSync(join(folder, "public/downloads"), { recursive: true });
      writeFileSync(join(folder, "public/downloads/manual.zip"), "planted");
      writeFileSync(join(folder, "public/downloads/manual.pdf"), "planted");
      copyShipped(folder);

      expect(build("production").status).toBe(0);
      expect(builtFiles()).toContain("downloads/manual.pdf");
      expect(stoppedIn(builtFiles())).toEqual(["/.vite/manifest.json", "/downloads/manual.zip"]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
      rmSync(join(copy, "public/downloads"), { recursive: true, force: true });
    }
  });
});

// It sells through the route of the orders, as a product would.
const PRICED = `
import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { action, implement } from "../../business/action/action.ts";
import { implementJob, job } from "../../business/jobs/jobs.ts";
import { PaidOrder, Sold } from "../../business/payments/payments.ts";
import { serveJson } from "../door.ts";
import type { AppEnv } from "../env.ts";

const makeIt = job({
  name: "make_it",
  does: "Make it.",
  input: PaidOrder,
  steps: { make: { output: Schema.Null, timeoutMs: 1000 } },
});

export const madeIt = implementJob(makeIt, { make: () => Effect.succeed(null) });

const { buyIt } = implement({
  buyIt: action({
    name: "buy_it",
    does: "Buy it.",
    allowed: "anyone",
    once: true,
    costs: true,
    price: { amount: 100, currency: "usd", title: "It", page: (id) => "/r?id=" + id, backTo: "/", makes: makeIt },
    input: Schema.Struct({ size: Schema.Int }),
    output: Sold,
    refuses: [],
  }),
}, {});

export const orderRoutes = new Hono<AppEnv>()
  .post("/", serveJson(buyIt, { respond: (c, sold) => c.json(sold, 201) }));
`;

describe("a production build that sells something", () => {
  it("starts in the runtime of Cloudflare, which allows less than Node outside a request", async () => {
    const routes = join(copy, "src/server/app/routes/orders.ts");
    const jobs = join(copy, "src/server/app/jobs.ts");
    const settings = join(copy, "settings.ts");

    const originals = [routes, jobs, settings].map(
      (file) => [file, readFileSync(file, "utf8")] as const,
    );

    writeFileSync(routes, PRICED);
    writeFileSync(
      settings,
      readFileSync(settings, "utf8").replace(/(PAYMENTS: .*) = .*;/u, "$1 = {};"),
    );
    writeFileSync(
      jobs,
      readFileSync(jobs, "utf8")
        .replace("sendEmail,\n]", "sendEmail, madeIt]")
        .concat('import { madeIt } from "./routes/orders.ts";\n'),
    );

    const { status, output, ships } = build("production");

    for (const [file, original] of originals) {
      writeFileSync(file, original);
    }

    expect({ status, output }).toMatchObject({ status: 0 });
    expect(STRIPE.filter(ships)).toEqual(STRIPE);

    const limiter = bindings.rateLimit({ namespace: "1", simple: { limit: 100, period: 60 } });
    const main = join(copy, ".cloudflare/output/v1/workers/default/bundle/index.js");

    const miniflare = new Miniflare({
      workers: [
        {
          config: {
            name: "sells",
            compatibilityDate: "2026-12-17",
            compatibilityFlags: ["nodejs_compat"],
            manifest: {
              mainModule: "index.js",
              modulesRoot: "/",
              modules: { "index.js": { type: "esm", contents: readFileSync(main, "utf8") } },
            },
            env: {
              // Opened by nothing here: the answer comes before the action runs.
              DB: bindings.json({ connectionString: "none" }),
              API_LIMITER: limiter,
              IP_LIMITER: limiter,
              VERSION: bindings.versionMetadata(),
            },
          },
        },
      ],
    });

    try {
      const origin = await miniflare.ready;

      const answer = await fetch(new URL("/api/public/orders", origin), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "not JSON",
      });

      expect([answer.status, await answer.text()]).toEqual([
        400,
        expect.stringContaining("malformed-json"),
      ]);

      expect(await (await postTo(origin, "tools/list")).text()).toContain('"buy_it"');
    } finally {
      await miniflare.dispose();
    }
  });
});
