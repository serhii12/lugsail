import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect, it } from "vite-plus/test";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

const COMMENT_RULES = [
  "anti-slop/no-file-header-comment",
  "anti-slop/no-jsdoc-without-tags",
  "anti-slop/no-narration-comments",
  "anti-slop/no-restating-comments",
  "anti-slop/no-section-comments",
  "comments/interface-opening",
  "comments/max-comment-lines",
  "comments/no-process-comments",
];

const CONFIG = {
  lint: {
    jsPlugins: ["anti-slop", "comments"].map((name) => ({
      name,
      specifier: join(REPO, `tools/oxlint/${name}/index.ts`),
    })),
    settings: { comments: { interfaceFiles: String.raw`/business/([^/]+)/\1\.ts$` } },
    rules: Object.fromEntries(COMMENT_RULES.map((rule) => [rule, "error"])),
  },
  fmt: { printWidth: 100 },
};

const MESSY = `import { parseBody } from "./parse.ts";

// ==========================
// Never reorder: the lock comes first.
// ==========================

/** The pool closes idle sockets after 30 s. */
export const pool = 5;

// --------------------------

// Parse the body
export const body = parseBody(pool); // parse body

/* ------------------------ */
/** The head goes first. */
export const head = parseBody("head");

export const read = () => {
  // SAFETY: the row was checked above.
  // --------
  return parseBody(body);

  // --------
};
`;

const CLEAN = `import { parseBody } from "./parse.ts";

// Never reorder: the lock comes first.

// The pool closes idle sockets after 30 s.
export const pool = 5;

export const body = parseBody(pool);

// The head goes first.
export const head = parseBody("head");

export const read = () => {
  // SAFETY: the row was checked above.
  // --------
  return parseBody(body);
};
`;

const FOR_A_PERSON = `// This file handles the body.

// Phase 1: the lock
export const lock = 1;

// The first reason
// the second reason
// the third reason
export const pool = 5;

// Closes S1.
export const body = 2;
`;

const TIMEOUT = 30_000;

let folder = "";

const check = (...args: readonly string[]) =>
  spawnSync(process.execPath, [join(REPO, "node_modules/vite-plus/bin/vp"), "check", ...args], {
    cwd: folder,
    encoding: "utf8",
  });

const write = (name: string, code: string) => {
  const path = join(folder, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, code);
};

const read = (name: string) => readFileSync(join(folder, name), "utf8");

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "comment-rules-"));
  write("package.json", '{ "name": "sample", "private": true, "type": "module" }');
  write("vite.config.ts", `export default ${JSON.stringify(CONFIG)};`);
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

it(
  "cleans a file in one run, and the next run changes nothing",
  () => {
    write("messy.tsx", MESSY);

    expect(check("messy.tsx").status).toBe(1);
    expect(check("--fix", "messy.tsx")).toMatchObject({ status: 0 });
    expect(read("messy.tsx")).toBe(CLEAN);

    // A plain check also covers the format, so the fix left nothing for the formatter.
    expect(check("messy.tsx")).toMatchObject({ status: 0 });
    expect(check("--fix", "messy.tsx")).toMatchObject({ status: 0 });
    expect(read("messy.tsx")).toBe(CLEAN);
  },
  TIMEOUT,
);

it(
  "reports what a person must rewrite, and leaves it alone",
  () => {
    write("person.ts", FOR_A_PERSON);

    const { status, stdout, stderr } = check("--fix", "person.ts");
    const output = stdout + stderr;

    expect(status).toBe(1);
    expect(read("person.ts")).toBe(FOR_A_PERSON);
    expect(output).toContain("anti-slop(no-file-header-comment)");
    expect(output).toContain("anti-slop(no-narration-comments)");
    expect(output).toContain("anti-slop(no-section-comments)");
    expect(output).toContain("comments(max-comment-lines)");
    expect(output).toContain("comments(no-process-comments)");
  },
  TIMEOUT,
);

it(
  "knows an interface file by its path",
  () => {
    const code = "// Tenants keep the data of customers apart.\n\nexport const a = 1;\n";
    write("business/tenants/tenants.ts", code);
    write("business/tenants/roles.ts", code);
    write("business/members/members.ts", "export const a = 1;\n");

    const { stdout, stderr } = check("business");
    const output = stdout + stderr;

    expect(output).toContain("Found 2 errors");
    expect(output).toMatch(/no-file-header-comment[^[]+\[business\/tenants\/roles\.ts/u);
    expect(output).toMatch(/interface-opening[^[]+\[business\/members\/members\.ts/u);
  },
  TIMEOUT,
);
