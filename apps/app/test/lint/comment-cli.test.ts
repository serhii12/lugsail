import { afterAll, expect, it } from "vite-plus/test";

import { openSampleFolder } from "./check-files.ts";

const MESSY = `import { parseBody } from "./parse.ts";

// ==========================
// Never reorder: the lock comes first.
// ==========================
export const lock = 1;

/** The pool closes idle sockets after 30 s. */
export const pool = 5;

// --------------------------

// The body is parsed once.
export const MAX_LINES = parseBody(pool);

export const read = () => {
  // --------

  // SAFETY: the row was checked above.
  // --------
  return parseBody(lock);
};
`;

const CLEAN = `import { parseBody } from "./parse.ts";

// Never reorder: the lock comes first.
export const lock = 1;

// The pool closes idle sockets after 30 s.
export const pool = 5;

// The body is parsed once.
export const MAX_LINES = parseBody(pool);

export const read = () => {
  // SAFETY: the row was checked above.
  // --------
  return parseBody(lock);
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
export const list = [
  // --------
  1,
];

// user name
export const userName = 3;
`;

const TIMEOUT = 30_000;

const folder = openSampleFolder();

afterAll(folder.remove);

it(
  "cleans a file in one run, and the next run changes nothing",
  () => {
    folder.write("messy.tsx", MESSY);

    expect(folder.vp("check", "messy.tsx").status).toBe(1);
    expect(folder.vp("check", "--fix", "messy.tsx")).toMatchObject({ status: 0 });
    expect(folder.read("messy.tsx")).toBe(CLEAN);

    expect(folder.vp("check", "messy.tsx")).toMatchObject({ status: 0 });
  },
  TIMEOUT,
);

it(
  "reports what a person must rewrite, and leaves it alone",
  () => {
    folder.write("person.ts", FOR_A_PERSON);

    const { status, output } = folder.vp("check", "--fix", "person.ts");

    expect(status).toBe(1);
    expect(folder.read("person.ts")).toBe(FOR_A_PERSON);
    expect(output).toContain("anti-slop(no-file-header-comment)");
    expect(output).toContain("anti-slop(no-narration-comments)");
    expect(output).toContain("anti-slop(no-restating-comments)");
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
    folder.write("apps/app/src/server/business/tenants/tenants.ts", code);
    folder.write("apps/app/src/server/business/tenants/roles.ts", code);
    folder.write("apps/app/src/server/business/members/members.ts", "export const a = 1;\n");

    const { output } = folder.vp("check", "apps");

    expect(output).toContain("Found 2 errors");
    expect(output).toMatch(
      /no-file-header-comment[^[]+\[apps\/app\/src\/server\/business\/tenants\/roles\.ts/u,
    );
    expect(output).toMatch(
      /interface-opening[^[]+\[apps\/app\/src\/server\/business\/members\/members\.ts/u,
    );
  },
  TIMEOUT,
);
