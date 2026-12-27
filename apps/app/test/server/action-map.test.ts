import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { systemMap } from "../../scripts/system-map.ts";
import { type Action, gateCodesOf, noInput } from "../../src/server/business/action/action.ts";
import { Sold } from "../../src/server/business/payments/payments.ts";
import { buyResult } from "../support/shop-products.ts";

const APP = join(import.meta.dirname, "../..");
const ACTION = pathToFileURL(join(APP, "src/server/business/action/action.ts")).href;
const EFFECT = pathToFileURL(createRequire(import.meta.url).resolve("effect")).href;

const IMPORTS = `
import { Schema } from "${EFFECT}";
import { action, noInput } from "${ACTION}";
`;

const DELETE = `action({
    name: "delete_board",
    does: "Delete the board for good.",
    allowed: ["owner"],
    confirm: true,
    input: noInput,
    output: Schema.Struct({}),
    refuses: [],
  })`;

const LOST = DELETE.replace("delete_board", "lose_board");

const boardsFile = (allowed = '["owner", "admin"]') => `${IMPORTS}
// Each action( here has a run function in internal/.
export const NO_BOARD = null;

export const actions = {
  rename: action({
    name: "rename_board",
    does: "Rename the board.",
    allowed: ${allowed},
    input: Schema.Struct({ name: Schema.String.check(Schema.isMaxLength(80)) }),
    output: Schema.Struct({}),
    refuses: ["version-conflict", "name-taken"],
    records: "board.renamed",
  }),
  delete: ${DELETE},
};
`;

const PLAIN = '{ name: "x_y", does: "X.", allowed: ["owner"], refuses: [] }';

const TABLE = `## Shared boards

| Action         | Route        | What it does               | Who may      | Needs a person | Can refuse with                  | Records         |
| -------------- | ------------ | -------------------------- | ------------ | -------------- | -------------------------------- | --------------- |
| \`rename_board\` | \`not served\` | Rename the board.          | owner, admin | no             | \`version-conflict\`, \`name-taken\` | \`board.renamed\` |
| \`delete_board\` | \`not served\` | Delete the board for good. | owner        | yes            | \`needs-confirmation\`             | nothing         |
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

const SHOW = {
  name: "show_board",
  does: "Show it.",
  allowed: "anyone",
  input: noInput,
  output: Schema.Null,
  refuses: [],
} satisfies Action;

const rowFor = (allowed: "anyone" | "signed-in") =>
  systemMap([{ title: "Boards", actions: [{ ...SHOW, allowed, once: true, costs: true }] }]);

const forSale = (name: string, amount: number, currency: string) => ({
  ...buyResult.action,
  name,
  price: { ...buyResult.action.price, amount, currency, title: "It" },
});

describe("the system map", () => {
  let folder = "";

  const page = () => join(folder, "system.md");

  const inFolder = () => [
    "--business",
    join(folder, "business"),
    "--page",
    page(),
    "--actions",
    join(folder, "actions.json"),
  ];

  const write = (path: string, source: string) => {
    const file = join(folder, "business", path);

    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  };

  const writeBoards = (source = boardsFile()) => {
    write("shared-boards/shared-boards.ts", source);
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "system-map-"));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true });
  });

  it("writes one table for each feature", () => {
    writeBoards();

    expect(runMap(...inFolder())).toEqual(PASSED);
    expect(readFileSync(page(), "utf8")).toContain(TABLE);
  });

  it("fails the check when an action changed and the page did not", () => {
    writeBoards();
    runMap(...inFolder());
    expect(runMap("--check", ...inFolder())).toEqual(PASSED);

    writeBoards(boardsFile('["owner"]'));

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
    writeBoards(boardsFile('["owner"]'));

    expect(runMap("--check", ...inFolder()).status).toBe(1);
  });

  it("reads past files that declare no action", () => {
    writeBoards();
    write(
      "shared-boards/internal/run.ts",
      `import { implement, Refused } from "${ACTION}";\nimport { actions } from "../shared-boards.ts";`,
    );
    write("auth/auth.ts", "export const LIMIT = 3;");

    expect(runMap(...inFolder())).toEqual(PASSED);
    expect(readFileSync(page(), "utf8")).toContain(TABLE);
  });

  it.each([
    ["with a space before the bracket", boardsFile().replaceAll("action({", "action ({")],
    [
      "through a renamed import",
      boardsFile().replace("{ action,", "{ action as make,").replaceAll("action({", "make({"),
    ],
    ["beside a comment that names one", `${boardsFile()}\n/* action({ }) */`],
  ])("reads an action %s", (_case, source) => {
    writeBoards(source);

    expect(runMap(...inFolder())).toEqual(PASSED);
    expect(readFileSync(page(), "utf8")).toContain(TABLE);
  });

  it.each([
    [
      "that is missing while another is listed twice",
      `${IMPORTS}\nconst a = ${DELETE};\nconst b = ${LOST};\nexport const actions = { a, again: a };`,
    ],
    ["in another export", `${boardsFile()}\nexport const deleteBoard = ${LOST};`],
    ["in a value that is not exported", `${boardsFile()}\nconst deleteBoard = ${LOST};`],
    ["under another export name", boardsFile().replace("const actions", "const boards")],
    [
      "under a second name in the same list",
      `${IMPORTS}\nconst remove = ${DELETE};\nexport const actions = { delete: remove, remove };`,
    ],
    [
      "under a second name in another list",
      `${boardsFile()}\nexport const more = { remove: actions.delete };`,
    ],
    ["under a second name of its own", `${boardsFile()}\nexport const remove = actions.delete;`],
    ["as a plain object", `export const actions = { x: ${PLAIN} };`],
    ["with a key that has no value", boardsFile().replace('"board.renamed"', "undefined")],
  ])("refuses to guess about an action %s", (_case, source) => {
    writeBoards(source);

    for (const flags of [[], ["--check"]]) {
      expect(runMap(...flags, ...inFolder())).toEqual({
        status: 1,
        stderr: expect.stringMatching(/`actions` of business/u),
      });
    }

    expect(existsSync(page())).toBe(false);
  });

  it.each([
    ["shared-boards/members.ts", `${IMPORTS}\nexport const remove = ${LOST};`],
    ["shared-boards/internal/run.ts", `${IMPORTS}\nconst remove = ${LOST};`],
    [
      "shared-boards/internal/alias.ts",
      `${IMPORTS.replace("{ action,", "{ action as make,")}\nconst remove = ${LOST.replace("action(", "make (")};`,
    ],
    ["loose.ts", `${IMPORTS}\nexport const actions = { remove: ${LOST} };`],
  ])("refuses an action in %s", (path, source) => {
    writeBoards();
    write(path, source);

    expect(runMap("--check", ...inFolder())).toEqual({
      status: 1,
      stderr: expect.stringContaining("lose_board: list it once, in `actions` of business"),
    });
  });

  it("says so when there is no feature yet", () => {
    expect(systemMap([])).toContain("There are no features yet.");
  });

  it("keeps a pipe in a sentence from splitting the row", () => {
    const show = { ...SHOW, does: "Show open | closed cards." };

    expect(systemMap([{ title: "Boards", actions: [show] }])).toContain(
      String.raw`| Show open \| closed cards. |`,
    );
  });

  it("makes an action for anyone stand out from one that needs an account", () => {
    expect(rowFor("anyone")).toContain("| Show it.     | **anyone** |");
    expect(rowFor("signed-in")).toContain("| Show it.     | anyone signed in |");
    expect(rowFor("anyone")).toContain(
      "`bot-check-failed`, `idempotency-key-required`, `idempotency-key-in-use`, `idempotency-key-reused`",
    );
  });

  it("lists what is for sale, with its price as a person writes it", () => {
    const map = systemMap([
      {
        title: "Shop",
        actions: [forSale("buy_one", 1250, "usd"), forSale("buy_two", 1200, "jpy")],
      },
    ]);

    expect(map).toContain(
      "| `buy_one` | It                      | USD 12.50 | `make_result`     |",
    );
    expect(map).toContain(
      "| `buy_two` | It                      | JPY 1,200 | `make_result`     |",
    );
    expect(systemMap([])).toContain("No action has a price.");
  });

  it("names what an app that sells nothing does not have, and nothing else", () => {
    const map = readFileSync(join(APP, "../../docs/system.md"), "utf8");
    const [, names = ""] = /does not have these: (.+)\.\n/u.exec(map) ?? [];

    expect(names.split(", ")).toEqual(["`resend_links`", "`send_order_links`", "`repair_orders`"]);
    expect(systemMap([])).not.toContain("does not have these");
  });

  it("says that any action refuses a malformed idempotency key", () => {
    expect(systemMap([])).toContain("`idempotency-key-required`");
  });

  it("matches docs/system.md and docs/actions.json in this repo", () => {
    expect(runMap("--check")).toEqual(PASSED);
  });

  it("fails the check when only the contract in docs/actions.json is old", () => {
    const old = join(folder, "actions.json");
    const now = readFileSync(join(APP, "../../docs/actions.json"), "utf8");

    writeFileSync(old, now.replace('"rename_tenant"', '"rename_team"'));

    expect(runMap("--check", "--actions", old)).toEqual({
      status: 1,
      stderr: `${old} is stale. Run: node apps/app/scripts/system-map.ts\n`,
    });
  });
});

const KEYS = ["idempotency-key-required", "idempotency-key-in-use", "idempotency-key-reused"];

const { price: PRICE } = forSale("buy_it", 1, "usd");

describe("the codes that the gate can answer with", () => {
  it.each<[string, Partial<Action>, ReadonlyArray<string>]>([
    ["for anyone", {}, ["invalid-input"]],
    ["for anyone signed in", { allowed: "signed-in" }, ["unauthenticated", "invalid-input"]],
    [
      "for a role, by a person",
      { allowed: ["owner"], confirm: true },
      ["unauthenticated", "not-found", "invalid-input", "forbidden", "needs-confirmation"],
    ],
    ["at our cost", { costs: true }, ["invalid-input", "bot-check-failed"]],
    [
      "for a price",
      { costs: true, once: true, output: Sold, price: PRICE },
      ["invalid-input", "bot-check-failed", "payment-required"],
    ],
  ])("%s", (_case, changes, codes) => {
    expect(gateCodesOf({ ...SHOW, ...changes })).toEqual([...codes, ...KEYS]);
  });
});
