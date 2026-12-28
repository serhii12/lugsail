import { execFileSync } from "node:child_process";
import { chmodSync, rmSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { SECRETS } from "../support/cloudflare-product.ts";
import {
  CREATE,
  createD1Deploy,
  type D1Deploy,
  ID,
  MADE,
  madeText,
  OTHER_ID,
  ZEROS,
} from "../support/d1-deploy.ts";

// Each one starts real programs, some of them many times.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let rig: D1Deploy;

beforeAll(async () => {
  rig = await createD1Deploy();

  return () => rig.stop();
});

beforeEach(() => rig.start());

// Whatever broke, the next run finds the database by its name.
const expectNoSecond = async () => {
  const { status, output } = await rig.deploy();

  expect(status).toBe(1);
  expect(output).toContain(`with the ID ${ID}. If this is the database of this app`);
  expect(rig.creates()).toHaveLength(1);
  expect(rig.saved()).toBe(madeText(ZEROS));
};

describe("the ID of a release", () => {
  it.each([
    ["an ID that is in no commit", ZEROS, ID, `/d1/database/${ID}`],
    ["zeros that are in no commit", ID, ZEROS, "list"],
  ])("is not %s, also when Git takes the file back in time", async (_name, inGit, onDisk, look) => {
    rig.answerNew();
    rig.commitId(inGit);
    rig.product.write(MADE, madeText(onDisk));
    rig.api.when(look === "list" ? rig.list : look, () =>
      rig.product.git("checkout", "--quiet", MADE),
    );

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(output).toContain("The ID in made.json changed while this ran. Run it again.");
    expect(rig.product.calls()).toEqual([]);
    expect(rig.saved()).toBe(madeText(inGit));
  });

  it.each([
    ["a list with the placeholder", [ZEROS]],
    ["a list with a real ID", [ID]],
    ["a number", 0],
  ])("is not %s", async (_name, id) => {
    rig.answerNew();
    rig.product.write(MADE, JSON.stringify({ id }));
    rig.product.git("commit", "--quiet", "--all", "--message", "id");

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(output).toContain("The production D1 ID is not a real one.");
    expect(rig.product.calls()).toEqual([]);
  });
});

describe("a make step that breaks off", () => {
  it.each([
    ["the placeholder", ZEROS, undefined],
    ["a database with another name", OTHER_ID, "marked"],
  ])("saves no answer about %s", async (_name, uuid, name) => {
    rig.api.answer(CREATE, { uuid, name: name ?? rig.product.worker });

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(output).toContain("cf did not say that it made the database, but it is there now.");
    await expectNoSecond();
  });

  it.each([
    ["shows nothing", () => rig.api.answer(rig.list, [])],
    ["is refused", () => rig.api.fail(rig.list, 403)],
  ])("says that nobody knows when the answer was lost and the list %s", async (_name, set) => {
    rig.product.onCf("d1", `if [ "$2" = create ]; then echo > "$HERE/answer"; STATUS=1; fi`);
    rig.api.when(CREATE, set);

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(output).toContain(
      `The D1 database ${rig.product.worker} may be made, and nobody can tell. Before you run the command again, look at the account: in apps/app, vp exec cf d1 list.`,
    );
    expect(output).not.toContain("cf did not make");
    expect(rig.saved()).toBe(madeText(ZEROS));
  });

  it("names the database when the answer was lost", async () => {
    rig.product.onCf("d1", `if [ "$2" = create ]; then echo > "$HERE/answer"; STATUS=1; fi`);

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(output).toContain("cf did not say that it made the database, but it is there now.");
    expect(output).toContain(ID);
    expect(rig.saved()).toBe(madeText(ZEROS));
    await expectNoSecond();
  });

  it("prints the ID when made.json could not be written", async () => {
    const folder = join(rig.product.app, MADE, "..");

    chmodSync(folder, 0o555);

    const { status, output } = await rig.deploy();

    chmodSync(folder, 0o755);

    expect(status).toBe(1);
    expect(output).toContain(`with the ID ${ID}, but ${MADE} could not be written.`);
    await expectNoSecond();
  });

  it("makes no second one after the run was killed", async () => {
    rig.product.onCf("d1", `if [ "$2" = create ]; then kill -9 $PPID; fi`);

    const { status, output } = await rig.deploy();

    expect(status).toBeNull();
    expect(output).not.toContain(ID);
    await expectNoSecond();
  });

  it("leaves the old file whole and the ID on the screen when it is killed in the save", async () => {
    const fifo = join(rig.product.app, `${MADE}.new`);

    // A pipe that nobody reads holds the save between its two parts.
    execFileSync("mkfifo", [fifo]);

    try {
      const { status, output } = await rig.product.run("deploy-run", { typed: "yes", killAt: ID });

      expect(status).toBeNull();
      expect(output).toContain(`The new D1 database ${rig.product.worker} has the ID ${ID}.`);
      expect(rig.saved()).toBe(madeText(ZEROS));
      await expectNoSecond();
    } finally {
      rmSync(fifo, { force: true });
    }
  });

  it("shows why Cloudflare refused, and no secret", async () => {
    rig.realCf();
    rig.api.fail(CREATE, 403);
    // Nothing was made.
    rig.api.when(CREATE, () => rig.api.answer(rig.list, []));
    rig.product.onCf(
      "d1",
      `if [ "$2" = create ]; then echo "token $CLOUDFLARE_API_TOKEN of $CLOUDFLARE_ACCOUNT_ID" >&2; fi`,
    );

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(output).toContain("Check your API token permissions");
    expect(output).toContain("token <CLOUDFLARE_API_TOKEN> of <CLOUDFLARE_ACCOUNT_ID>");
    expect(output).toContain(`cf did not make the D1 database ${rig.product.worker}.`);
    expect(Object.values(SECRETS).filter((secret) => output.includes(secret))).toEqual([]);
    expect(rig.saved()).toBe(madeText(ZEROS));
  });

  it("knows that nothing was made when Cloudflare gives a reason and no code", async () => {
    rig.realCf();
    rig.api.serve(CREATE, () =>
      Promise.resolve({
        status: 400,
        raw: JSON.stringify({
          success: false,
          errors: [{ message: "Marked reason" }],
          messages: [],
          result: null,
        }),
      }),
    );
    // Nothing was made.
    rig.api.when(CREATE, () => rig.api.answer(rig.list, []));

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(output).toContain("Marked reason");
    expect(output).toContain(`cf did not make the D1 database ${rig.product.worker}.`);
    expect(rig.saved()).toBe(madeText(ZEROS));
  });

  it("gives cf nothing else of the shell", async () => {
    await rig.product.run("deploy-run", { typed: "yes", env: { UNRELATED_SHELL_KEY: "marked" } });

    expect(rig.names()).toEqual(["d1 create"]);
    expect(rig.product.envOf("d1")).not.toContain("marked");
  });

  // The secrets of the Worker go in a file, and the ones of the database to its driver.
  it("gives cf the account and no other secret, and git none at all", async () => {
    rig.commitId(ID);
    rig.answerNew();

    const { status } = await rig.deploy();

    expect(status).toBe(0);
    expect(rig.names()).toContain("d1 migrations");

    const { CLOUDFLARE_API_TOKEN: token, ...others } = SECRETS;
    const [cf, git] = [rig.product.envsOf("cf"), rig.product.envsOf("git")];

    expect(cf).toContain(token);
    expect(Object.values(others).filter((secret) => cf.includes(secret))).toEqual([]);
    expect(Object.values(SECRETS).filter((secret) => git.includes(secret))).toEqual([]);
  });
});
