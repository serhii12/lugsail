import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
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

describe("the first deploy to D1", () => {
  it("asks, makes the database, writes its ID and ends there", async () => {
    rig.realCf();

    const { status, output } = await rig.product.run("deploy-run", { typed: "yes" });

    expect(status).toBe(1);
    // Only what this run does.
    expect(output).not.toMatch(/Apply the migrations|in front of visitors|DEPLOY_ENABLED/u);
    expect(output).toMatch(
      new RegExp(`only makes the D1 database ${rig.product.worker} in .*Type yes: `, "u"),
    );
    expect(output).toContain(
      `Made the D1 database ${rig.product.worker}, with the ID ${ID}. Commit ${MADE}, which holds the ID now. Then run the command again.\nNothing was deployed.`,
    );
    expect(rig.saved()).toBe(madeText(ID));
    // No build, no migration, no upload and no commit.
    expect(rig.product.calls()).toEqual([`d1 create --name ${rig.product.worker}`]);
    expect(rig.product.git("status", "--porcelain")).toBe(`M ${MADE}`);
  });

  it("goes out in the second run, once the ID is committed", async () => {
    await rig.deploy();

    rig.answerNew();

    // The person has not committed yet.
    const early = await rig.deploy();

    expect(early.status).toBe(1);
    expect(early.output).toContain("Commit or undo your changes first. A release is one commit.");
    expect(rig.names()).toEqual(["d1 create"]);

    rig.product.git("commit", "--quiet", "--all", "--message", "id");
    rig.realCf();

    const { status, output } = await rig.deploy();

    expect({ status, output }).toMatchObject({ status: 0 });
    expect(rig.names().map((name) => name.replace(/^(build|deploy|verify) .*/u, "$1"))).toEqual([
      "d1 create",
      "build",
      "d1 migrations",
      "deploy",
      "verify",
    ]);
    expect(rig.creates()).toHaveLength(1);
  });

  // Exit code 2 says that nobody was there.
  it.each([
    ["the answer no", { typed: "no" }, 1],
    ["no answer", {}, 2],
    ["no answer to --yes, which is only for a release", { args: ["--yes"] }, 2],
  ] as const)("makes nothing after %s", async (_name, options, code) => {
    const { status, output } = await rig.product.run("deploy-run", options);

    expect(output).toMatch(/Type yes: /u);
    expect(status).toBe(code);
    expect(output).toContain("Nothing was deployed.");
    expect(rig.creates()).toEqual([]);
    expect(rig.saved()).toBe(madeText(ZEROS));
  });

  it.each([
    ["--yes", { args: ["--yes"] }],
    ["yes through a pipe", { typed: "yes" }],
  ] as const)("makes nothing in a pipeline, with %s", async (_name, options) => {
    const { status, output } = await rig.product.run("deploy-run", {
      ...options,
      env: { CI: "true" },
    });

    // The same code as for a person who is not there.
    expect(status).toBe(2);
    expect(output).toContain(
      "is not made yet, so run `vp run deploy` on your own machine, which makes it. Then commit its ID and push.",
    );
    expect(rig.creates()).toEqual([]);
    expect(rig.saved()).toBe(madeText(ZEROS));
  });

  it("does not call it a step for a person while a setting is wrong too", async () => {
    const { status, output } = await rig.product.run("deploy-run", {
      args: ["--yes"],
      env: { CI: "true", AUTH_CLIENT_SECRET: "", CLOUDFLARE_API_TOKEN: "" },
    });

    expect(status).toBe(1);
    expect(output).toContain("CLOUDFLARE_API_TOKEN has no value.");
    expect(rig.creates()).toEqual([]);
  });

  it("makes nothing when a file changes while it asks", async () => {
    const { status, output } = await rig.product.run("deploy-run", {
      typed: "yes",
      atQuestion: () => rig.product.write("src/draft.ts", "export {};\n"),
    });

    expect(status).toBe(1);
    expect(output).toContain("changed since you were asked");
    expect(rig.creates()).toEqual([]);
  });

  it("says in deploy:check which command makes it, and makes nothing", async () => {
    const { status, output } = await rig.product.run("deploy-check");

    expect(status).toBe(1);
    expect(output).toContain(
      `- The D1 database ${rig.product.worker} is not made yet, so run \`vp run deploy\` on your own machine, which makes it.`,
    );
    expect(rig.creates()).toEqual([]);
  });

  it("tells a person what they can choose only by hand", async () => {
    const { output } = await rig.product.run("deploy-run", { typed: "no" });

    expect(output).toContain("nobody can give it a jurisdiction later");
  });
});

describe("no second database", () => {
  it.each(["deploy-run", "deploy-check"] as const)(
    "%s names one that has the name, and does not take it over",
    async (script) => {
      rig.exists();

      const { status, output } = await rig.product.run(script);

      expect(status).toBe(1);
      expect(output).toContain(rig.found());
      expect(rig.creates()).toEqual([]);
      expect(rig.saved()).toBe(madeText(ZEROS));
    },
  );

  it("looks again after the question", async () => {
    const { status, output } = await rig.product.run("deploy-run", {
      typed: "yes",
      atQuestion: () => rig.exists(),
    });

    expect(status).toBe(1);
    expect(output).toContain(rig.found());
    expect(rig.creates()).toEqual([]);
    expect(rig.saved()).toBe(madeText(ZEROS));
  });

  it("looks right before it makes one, because somebody else can be faster", async () => {
    let looks = 0;

    // The plan looks, the release looks again, and the third look is the one before the make step.
    rig.api.when(rig.list, () => {
      looks += 1;

      if (looks === 3) {
        rig.exists();
      }
    });

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(looks).toBe(3);
    expect(output).toContain(rig.found());
    expect(rig.creates()).toEqual([]);
  });

  it("does not take a name that only looks alike for the same one", async () => {
    rig.exists(OTHER_ID, `${rig.product.worker}-old`);

    const { output } = await rig.deploy();

    expect(output).toContain(`with the ID ${ID}`);
    expect(output).not.toContain(OTHER_ID);
    expect(rig.creates()).toHaveLength(1);
  });

  it.each([
    [
      "is refused",
      () => {
        rig.realCf();
        rig.api.fail(rig.list, 403);
      },
    ],
    ["has the placeholder as an ID", () => rig.exists(ZEROS)],
    ["is no list of databases", () => rig.api.answer(rig.list, [{ name: "harbor" }])],
    [
      "can go on",
      () =>
        rig.api.answer(
          rig.list,
          Array.from({ length: 10_000 }, () => ({ uuid: OTHER_ID, name: "x" })),
        ),
    ],
  ])("makes nothing when the list %s", async (_name, set) => {
    set();

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(output).toContain("cf could not tell whether the account has a D1 database");
    expect(rig.creates()).toEqual([]);
  });

  it.each(["harbor-db", OTHER_ID, ""])("makes nothing with the wrong ID %j", async (id) => {
    rig.commitId(id);

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(output).toMatch(/is not a real one|could not read the D1 database/u);
    expect(rig.product.calls()).toEqual([]);
    expect(rig.saved()).toBe(madeText(id));
  });
});
