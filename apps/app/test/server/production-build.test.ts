import { spawnSync } from "node:child_process";
import { cpSync, globSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

const APP_DIR = join(import.meta.dirname, "../..");

// Text of the fake identity provider that a minifier keeps.
const MARKERS = ["/__e2e", "idp.e2e", "e2e-client-secret", "fake-idp-key", "opaque-access-token"];

// A build of a copy, so it does not replace the output that another task reads.
const build = (mode: string) => {
  const copy = mkdtempSync(join(tmpdir(), "production-build-"));
  const files = ["src", "database", "public", "index.html", "package.json", "tsconfig.json"];

  for (const file of [...files, "tsr.config.json", "vite.config.ts", "cloudflare.config.ts"]) {
    cpSync(join(APP_DIR, file), join(copy, file), { recursive: true });
  }

  symlinkSync(join(APP_DIR, "node_modules"), join(copy, "node_modules"));

  const { status, stderr } = spawnSync(
    join(APP_DIR, "node_modules/.bin/vp"),
    ["build", "--mode", mode],
    { cwd: copy, encoding: "utf8", env: { ...process.env, AUTH_CLIENT_SECRET: "planted-secret" } },
  );

  const output = globSync(join(copy, ".cloudflare/output/**/*.{js,json,html,map}"))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");

  rmSync(copy, { recursive: true, force: true });

  return { status, stderr, found: (text: string) => output.includes(text) };
};

describe("the fake identity provider", () => {
  it.each(["development", "e2e"])("is in a %s build", (mode) => {
    const { status, stderr, found } = build(mode);

    expect({ status, stderr }).toMatchObject({ status: 0 });
    expect(MARKERS.filter((marker) => !found(marker))).toEqual([]);
  });

  it("is not in a production build, and neither is a secret of the build machine", () => {
    const { status, stderr, found } = build("production");

    expect({ status, stderr }).toMatchObject({ status: 0 });
    expect([...MARKERS, "planted-secret"].filter(found)).toEqual([]);
    expect(found("AUTH_CLIENT_SECRET")).toBe(true);
  });
});
