import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { systemMap } from "../../scripts/system-map.ts";

const APP = join(import.meta.dirname, "../..");
const ACTION = pathToFileURL(join(APP, "src/server/business/action/action.ts")).href;
const EFFECT = pathToFileURL(createRequire(import.meta.url).resolve("effect")).href;

const boardsFile = (allowed: string) => `
import { Schema } from "${EFFECT}";
import { action, noInput } from "${ACTION}";

export const Board = Schema.Struct({ name: Schema.String });
export const NO_BOARD = null;

export const boards = {
  rename: action({
    name: "rename_board",
    does: "Rename the board.",
    allowed: ${allowed},
    input: Schema.Struct({ name: Schema.String.check(Schema.isMaxLength(80)) }),
    output: Board,
    refuses: ["version-conflict", "name-taken"],
    records: "board.renamed",
  }),
  delete: action({
    name: "delete_board",
    does: "Delete the board for good.",
    allowed: ["owner"],
    confirm: true,
    input: noInput,
    output: Board,
    refuses: [],
  }),
};
`;

const TABLE = `## Shared boards

| Action         | What it does               | Who may      | Needs a person | Can refuse with                  | Records         |
| -------------- | -------------------------- | ------------ | -------------- | -------------------------------- | --------------- |
| \`rename_board\` | Rename the board.          | owner, admin | no             | \`version-conflict\`, \`name-taken\` | \`board.renamed\` |
| \`delete_board\` | Delete the board for good. | owner        | yes            | nothing more                     | nothing         |
`;

const runMap = (...args: ReadonlyArray<string>) => {
  const { status, stderr } = spawnSync(
    process.execPath,
    [join(APP, "scripts/system-map.ts"), ...args],
    { encoding: "utf8" },
  );

  return { status, stderr };
};

const PASSED = { status: 0, stderr: "" };

describe("the system map", () => {
  let folder = "";

  const page = () => join(folder, "system.md");
  const inFolder = () => ["--business", join(folder, "business"), "--page", page()];

  const writeBoards = (allowed: string) => {
    const feature = join(folder, "business/shared-boards");

    mkdirSync(feature, { recursive: true });
    writeFileSync(join(feature, "shared-boards.ts"), boardsFile(allowed));
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "system-map-"));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true });
  });

  it("writes one table for each feature", () => {
    writeBoards('["owner", "admin"]');

    expect(runMap(...inFolder())).toEqual(PASSED);
    expect(readFileSync(page(), "utf8")).toContain(TABLE);
  });

  it("fails the check when an action changed and the page did not", () => {
    writeBoards('["owner", "admin"]');
    runMap(...inFolder());
    expect(runMap("--check", ...inFolder())).toEqual(PASSED);

    writeBoards('["owner"]');

    const stale = readFileSync(page(), "utf8");

    expect(runMap("--check", ...inFolder())).toEqual({
      status: 1,
      stderr: expect.stringContaining("is stale. Run"),
    });
    expect(readFileSync(page(), "utf8")).toBe(stale);

    runMap(...inFolder());
    expect(runMap("--check", ...inFolder())).toEqual(PASSED);
  });

  it("fails the check when there is no page", () => {
    writeBoards('["owner"]');

    expect(runMap("--check", ...inFolder()).status).toBe(1);
  });

  it("says so when there is no feature yet", () => {
    expect(systemMap([])).toContain("There are no features yet.");
  });

  it("keeps a pipe in a sentence from splitting the row", () => {
    const show = {
      name: "show_board",
      does: "Show open | closed cards.",
      allowed: ["member"],
      refuses: [],
    };

    expect(systemMap([{ title: "Boards", actions: [show] }])).toContain(
      String.raw`| Show open \| closed cards. |`,
    );
  });

  it("matches docs/system.md in this repo", () => {
    expect(runMap("--check")).toEqual(PASSED);
  });
});
