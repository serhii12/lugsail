import { spawnSync } from "node:child_process";
import {
  cpSync,
  globSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { SIGN_IN } from "../../settings.ts";
import { activeDatabase } from "../support/adapter.ts";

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
  "Which inks stay dark",
];

const SETTINGS = ["idp.e2e", "e2e-client-secret"];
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

// A copy, so a build here does not replace the output that another task reads.
beforeAll(() => {
  copy = mkdtempSync(join(tmpdir(), "production-build-"));

  for (const file of FILES) {
    cpSync(join(APP_DIR, file), join(copy, file), { recursive: true });
  }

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

  const files = globSync(join(copy, ".cloudflare/output/**/*.{js,json,html,map}"))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");

  return { ...result, found: (text: string) => files.includes(text) };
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
    const { status, output, found } = build("production");

    expect({ status, output }).toMatchObject({ status: 0 });
    expect([...MARKERS, "planted-secret"].filter(found)).toEqual([]);
    expect(found("AUTH_CLIENT_SECRET")).toBe(true);
    expect(found(NEWEST ?? "no migration")).toBe(true);
    expect(run("cf", "deploy", "--dry-run", "--prebuilt").status).toBe(0);
  });
});
