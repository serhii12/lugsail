import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { migrationFiles } from "../../database/d1/migrations.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";
import { createProduct, type Product, SECRETS } from "../support/cloudflare-product.ts";

// Each one starts real programs, some of them many times.
vi.setConfig({ testTimeout: 60_000 });

const ID = "5b0c6a1e-7d3f-4c52-9a86-0f1e2d3c4b5a";
const OTHER_ID = "0d9c1b2a-7d3f-4c52-9a86-0f1e2d3c4b5a";
const ZEROS = "00000000-0000-0000-0000-000000000000";
const MADE = "database/d1/cloudflare/made.json";
const CREATE = "/d1/database";

let api: CloudflareApi;
let product: Product;
let list: string;

const madeText = (id: string) => `${JSON.stringify({ id }, null, 2)}\n`;

const saved = () => readFileSync(join(product.app, MADE), "utf8");

const commitId = (id: string) => {
  product.write(MADE, madeText(id));
  product.git("add", "--all");
  // Nothing changes when the copy has this ID already.
  product.git("commit", "--quiet", "--allow-empty", "--message", "id");
};

const exists = (id = ID, name = product.worker) => {
  api.answer(list, [{ uuid: id, name }]);
};

const deploy = () => product.run("deploy-run", { args: ["--yes"] });

const names = () => product.calls().map((call) => call.split(" ").slice(0, 2).join(" "));

const creates = () => api.asked().filter((path) => path === CREATE);

const found = () =>
  `The account already has a D1 database ${product.worker}, with the ID ${ID}. If this is the database of this app, put the ID in ${MADE}.`;

// Whatever broke, the next run finds the database by its name.
const expectNoSecond = async () => {
  const { status, output } = await deploy();

  expect(status).toBe(1);
  expect(output).toContain(`with the ID ${ID}. If this is the database of this app`);
  expect(creates()).toHaveLength(1);
  expect(saved()).toBe(madeText(ZEROS));
};

// An account with no database, that makes one when it is asked.
beforeEach(async () => {
  api = await startCloudflareApi();
  product = createProduct(api.env, "d1");
  list = `${CREATE}?name=${product.worker}&per_page=10000`;
  commitId(ZEROS);
  api.answer(list, []);
  api.answer(CREATE, { uuid: ID, name: product.worker, version: "production" });
  api.when(CREATE, () => exists());
});

afterEach(async () => {
  await api.stop();
  product.remove();
});

describe("the first deploy to D1", () => {
  it("asks, makes the database, writes its ID and ends there", async () => {
    const { status, output } = await product.run("deploy-run", { typed: "yes" });

    expect(status).toBe(1);
    expect(output).toContain(`- Make the D1 database ${product.worker}.\n- Apply the migrations`);
    expect(output).toMatch(
      new RegExp(`only makes the D1 database ${product.worker} in .*Type yes: `, "u"),
    );
    expect(output).toContain(
      `Made the D1 database ${product.worker}, with the ID ${ID}. Commit ${MADE}, which holds the ID now. Then run the command again.\nNothing was deployed.`,
    );
    expect(saved()).toBe(madeText(ID));
    // No build, no migration, no upload and no commit.
    expect(product.calls()).toEqual([`d1 create --name ${product.worker}`]);
    expect(product.git("status", "--porcelain")).toBe(`M ${MADE}`);
  });

  it("goes out in the second run, once the ID is committed", async () => {
    await deploy();

    api.answer(`/d1/database/${ID}`, { uuid: ID, name: product.worker });

    const answerRows = (query: string, rows: ReadonlyArray<string>) => {
      api.answer(
        `/d1/database/${ID}/raw`,
        [
          {
            results: { columns: ["name"], rows: rows.map((row) => [row]) },
            success: true,
            meta: {},
          },
        ],
        query,
      );
    };

    api.answer(`/d1/database/${ID}/query`, [{ results: [], success: true, meta: {} }]);
    answerRows("sqlite_master", []);
    // The first migration makes the table that says what ran.
    api.when(`/d1/database/${ID}/query`, () => {
      answerRows("sqlite_master", ["d1_migrations"]);
      answerRows(
        "FROM d1_migrations",
        migrationFiles().map(({ name }) => name),
      );
    });

    // The person has not committed yet.
    const early = await deploy();

    expect(early.status).toBe(1);
    expect(early.output).toContain("Commit or undo your changes first. A release is one commit.");
    expect(names()).toEqual(["d1 create"]);

    product.git("commit", "--quiet", "--all", "--message", "id");

    const { status, output } = await deploy();

    expect({ status, output }).toMatchObject({ status: 0 });
    expect(names().map((name) => name.replace(/^(build|deploy|verify) .*/u, "$1"))).toEqual([
      "d1 create",
      "build",
      "d1 migrations",
      "deploy",
      "verify",
    ]);
    expect(creates()).toHaveLength(1);
  });

  it.each(["no", undefined])("makes nothing after the answer %j", async (typed) => {
    const { status, output } = await product.run(
      "deploy-run",
      typed === undefined ? {} : { typed },
    );

    expect(status).toBe(1);
    expect(output).toContain("Nothing was deployed.");
    expect(creates()).toEqual([]);
    expect(saved()).toBe(madeText(ZEROS));
  });

  it("says in deploy:check which command makes it, and makes nothing", async () => {
    const { status, output } = await product.run("deploy-check");

    expect(status).toBe(1);
    expect(output).toContain(
      `- The D1 database ${product.worker} is not made yet, so run \`vp run deploy\` on your own machine, which makes it.`,
    );
    expect(creates()).toEqual([]);
  });

  it("tells a person what they can choose only by hand", async () => {
    const { output } = await product.run("deploy-run", { typed: "no" });

    expect(output).toContain("nobody can give it a jurisdiction later");
  });
});

describe("no second database", () => {
  it.each(["deploy-run", "deploy-check"] as const)(
    "%s names one that has the name, and does not take it over",
    async (script) => {
      exists();

      const args = script === "deploy-run" ? ["--yes"] : [];
      const { status, output } = await product.run(script, { args });

      expect(status).toBe(1);
      expect(output).toContain(found());
      expect(creates()).toEqual([]);
      expect(saved()).toBe(madeText(ZEROS));
    },
  );

  it("looks again after the question", async () => {
    const { status, output } = await product.run("deploy-run", {
      typed: "yes",
      atQuestion: () => exists(),
    });

    expect(status).toBe(1);
    expect(output).toContain(found());
    expect(creates()).toEqual([]);
    expect(saved()).toBe(madeText(ZEROS));
  });

  it("looks right before it makes one, because somebody else can be faster", async () => {
    let looks = 0;

    // The plan looks, the release looks again, and the third look is the one before the make step.
    api.when(list, () => {
      looks += 1;

      if (looks === 3) {
        exists();
      }
    });

    const { status, output } = await deploy();

    expect(status).toBe(1);
    expect(looks).toBe(3);
    expect(output).toContain(found());
    expect(creates()).toEqual([]);
  });

  it("does not take a name that only looks alike for the same one", async () => {
    exists(OTHER_ID, `${product.worker}-old`);

    const { output } = await deploy();

    expect(output).toContain(`with the ID ${ID}`);
    expect(output).not.toContain(OTHER_ID);
    expect(creates()).toHaveLength(1);
  });

  it.each([
    ["is refused", () => api.fail(list, 403)],
    ["is no list of databases", () => api.answer(list, [{ name: "harbor" }])],
    [
      "can go on",
      () =>
        api.answer(
          list,
          Array.from({ length: 10_000 }, () => ({ uuid: OTHER_ID, name: "x" })),
        ),
    ],
  ])("makes nothing when the list %s", async (_name, set) => {
    set();

    const { status, output } = await deploy();

    expect(status).toBe(1);
    expect(output).toContain("cf could not tell whether the account has a D1 database");
    expect(creates()).toEqual([]);
  });

  it.each(["harbor-db", OTHER_ID, ""])("makes nothing with the wrong ID %j", async (id) => {
    commitId(id);

    const { status, output } = await deploy();

    expect(status).toBe(1);
    expect(output).toMatch(/is not a real one|could not read the D1 database/u);
    expect(product.calls()).toEqual([]);
    expect(saved()).toBe(madeText(id));
  });
});

describe("a make step that breaks off", () => {
  it("names the database when the answer was lost", async () => {
    product.onCf("d1", `if [ "$2" = create ]; then echo > "$HERE/answer"; STATUS=1; fi`);

    const { status, output } = await deploy();

    expect(status).toBe(1);
    expect(output).toContain("cf did not say that it made the database, but it is there now.");
    expect(output).toContain(ID);
    expect(saved()).toBe(madeText(ZEROS));
    await expectNoSecond();
  });

  it("prints the ID when made.json could not be written", async () => {
    chmodSync(join(product.app, MADE), 0o444);

    const { status, output } = await deploy();

    expect(status).toBe(1);
    expect(output).toContain(`with the ID ${ID}, but ${MADE} could not be written.`);
    await expectNoSecond();
  });

  it("makes no second one after the run was killed", async () => {
    product.onCf("d1", `if [ "$2" = create ]; then kill -9 $PPID; fi`);

    const { status, output } = await deploy();

    expect(status).toBeNull();
    expect(output).not.toContain(ID);
    await expectNoSecond();
  });

  it("shows why Cloudflare refused, and no secret", async () => {
    api.fail(CREATE, 403);
    // Nothing was made.
    api.when(CREATE, () => api.answer(list, []));
    product.onCf("d1", `if [ "$2" = create ]; then echo "token $CLOUDFLARE_API_TOKEN" >&2; fi`);

    const { status, output } = await product.run("deploy-run", { args: ["--yes"] });

    expect(status).toBe(1);
    expect(output).toContain("Check your API token permissions");
    expect(output).toContain("token <CLOUDFLARE_API_TOKEN>");
    expect(output).toContain(`cf did not make the D1 database ${product.worker}.`);
    expect(Object.values(SECRETS).filter((secret) => output.includes(secret))).toEqual([]);
    expect(saved()).toBe(madeText(ZEROS));
  });

  it("gives cf nothing else of the shell", async () => {
    await product.run("deploy-run", { args: ["--yes"], env: { UNRELATED_SHELL_KEY: "marked" } });

    expect(names()).toEqual(["d1 create"]);
    expect(product.envOf("d1")).not.toContain("marked");
  });
});
