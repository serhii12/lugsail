import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { bindings } from "cf/config";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { applyMigrations, migrationFiles } from "../../database/d1/migrations.ts";
import { copyApp } from "../support/app-copy.ts";
import { jsonOf } from "../support/http.ts";
import { ERAS, postTo, readResult } from "../support/mcp.ts";
import { APP_ORIGIN } from "../support/server.ts";

const APP = join(import.meta.dirname, "../..");
const OUTPUT = ".cloudflare/output/v1/workers/default";

let copy: string;
let miniflare: Miniflare;
let origin: URL;
let config: { readonly compatibilityDate: string; readonly compatibilityFlags?: string[] };

// A project on D1 asks for no API of Node, but from the date 2026-08-04 on, the runtime gives them anyway:
// https://developers.cloudflare.com/workers/configuration/compatibility-flags/
// So they are shut off here, or the test would not see that some code needs one.
const WITHOUT_NODE = ["no_nodejs_compat", "no_nodejs_compat_v2"];

// The real build of a project on D1, in the runtime that it gets there.
beforeAll(async () => {
  copy = copyApp();

  for (const part of [
    "messages",
    "app-shell.html",
    "tsconfig.json",
    "tsr.config.json",
    "vite.config.ts",
  ]) {
    cpSync(join(APP, part), join(copy, part), { recursive: true });
  }

  const manifest = readFileSync(join(copy, "package.json"), "utf8");

  writeFileSync(
    join(copy, "package.json"),
    manifest.replace(/("#database\/\*": )".*"/u, '$1"./database/d1/*.ts"'),
  );

  const { status, stdout, stderr } = spawnSync(
    join(APP, "node_modules/.bin/vp"),
    ["build", "--mode", "production"],
    { cwd: copy, encoding: "utf8" },
  );

  if (status !== 0) {
    throw new Error(stdout + stderr);
  }

  config = JSON.parse(readFileSync(join(copy, OUTPUT, "worker.config.json"), "utf8"));

  const limiter = bindings.rateLimit({ namespace: "1", simple: { limit: 100, period: 60 } });
  const contents = readFileSync(join(copy, OUTPUT, "bundle/index.js"), "utf8");

  miniflare = new Miniflare({
    workers: [
      {
        config: {
          name: "door",
          compatibilityDate: config.compatibilityDate,
          compatibilityFlags: WITHOUT_NODE,
          manifest: {
            mainModule: "index.js",
            modulesRoot: "/",
            modules: { "index.js": { type: "esm", contents } },
          },
          env: {
            DB: { type: "d1", id: "door" },
            APP_ORIGIN: bindings.text(APP_ORIGIN),
            API_LIMITER: limiter,
            IP_LIMITER: limiter,
            VERSION: bindings.versionMetadata(),
          },
        },
      },
    ],
  });

  origin = await miniflare.ready;
  await applyMigrations(await miniflare.getD1Database("DB"), migrationFiles());
}, 60_000);

afterAll(async () => {
  await miniflare.dispose();
  rmSync(copy, { recursive: true, force: true });
});

it.each(ERAS)("has the MCP door with no API of Node, for a client of %s", async (era) => {
  expect(config.compatibilityFlags ?? []).toEqual([]);

  const { result } = await jsonOf<{ result: { tools: ReadonlyArray<{ name: string }> } }>(
    await postTo(origin, "tools/list", {}, era),
  );

  expect(result.tools.map(({ name }) => name)).toContain("read_order");

  // The database looked for it, and there is none.
  const call = { name: "read_order", arguments: { id: "a".repeat(43) } };
  const order = await postTo(origin, "tools/call", call, era);

  expect(await readResult(order)).toMatchObject({ isError: true, value: { code: "not-found" } });
});
