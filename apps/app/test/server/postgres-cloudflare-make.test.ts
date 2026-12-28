import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { deployOf } from "../../database/postgres/cloudflare/deploy.ts";
import { makerWith } from "../../database/postgres/cloudflare/make.ts";
import { APP_ROLE } from "../../database/postgres/migrations.ts";
import { isPipeline } from "../../hosting/cloudflare/cf.ts";
import { askFastCf } from "../support/cloudflare-cf.ts";
import {
  CREATE,
  createPostgresDeploy,
  ID,
  listPath,
  MADE,
  madeText,
  OTHER_ID,
  PASSWORD,
  type PostgresDeploy,
  ZEROS,
} from "../support/postgres-cloudflare-deploy.ts";

// Each one starts real programs.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let rig: PostgresDeploy;

beforeAll(async () => {
  rig = await createPostgresDeploy();

  // Runs at the end, and only when the line above went well.
  return () => rig.stop();
});

beforeEach(() => rig.start());

afterEach(() => rig.end());

const expectNothing = () => {
  expect(rig.calls()).toEqual([]);
  expect(rig.bodies()).toEqual([]);
  expect(rig.saved()).toBe(madeText(ZEROS));
};

const found = () =>
  `The account already has a Hyperdrive config ${rig.product.worker}, with the ID ${ID}. If this is the config of this app, put the ID in ${MADE}.`;

describe("the first deploy with Hyperdrive", () => {
  it("shows the address, asks, makes one config with caching off, saves its ID and ends", async () => {
    rig.realCf();

    const { worker } = rig.product;
    const { status, output, stdout } = await rig.deploy();

    expect({ status, output }).toMatchObject({ status: 1 });
    expect(stdout.split("Type yes: ")[0]).toContain(
      `The Hyperdrive config ${worker} will connect to this database, with caching off:\n- host: localhost\n- port: ${rig.port}\n- database: ${rig.database}\n- user: ${APP_ROLE}\n`,
    );
    expect(output).toContain(
      `Made the Hyperdrive config ${worker}, with the ID ${ID}. Commit ${MADE}, which holds the ID now. Then run the command again.\nNothing was deployed.`,
    );
    expect(rig.bodies()).toEqual([
      {
        name: worker,
        caching: { disabled: true },
        origin: {
          scheme: "postgres",
          host: "localhost",
          port: rig.port,
          database: rig.database,
          user: APP_ROLE,
          password: PASSWORD,
        },
      },
    ]);
    expect(rig.saved()).toBe(madeText(ID));
    // No build, no migration, no upload and no commit.
    expect(rig.calls()).toHaveLength(1);
    expect(rig.product.git("status", "--porcelain")).toBe(`M ${MADE}`);
  });

  it("goes out in the second run, once the ID is committed", async () => {
    rig.realCf();
    rig.commitId(ID);
    rig.api().answer(`${CREATE}/${ID}`, {
      id: ID,
      name: rig.product.worker,
      origin: {
        scheme: "postgres",
        host: "localhost",
        port: rig.port,
        database: rig.database,
        user: APP_ROLE,
      },
      caching: { disabled: true },
    });

    const { status, output } = await rig.run("deploy-run", { typed: "yes" });

    expect({ status, output }).toMatchObject({ status: 0 });
    expect(rig.calls().map((call) => call.split(" ")[0])).toEqual(["build", "deploy", "verify"]);
    expect(rig.bodies()).toEqual([]);
  });

  it("hands the password to cf in a file that nobody else can open, and nowhere else", async () => {
    rig.product.onCf(
      "hyperdrive",
      `if [ "$2" = create ]; then (ls -ld "$SECRETS"; ls -ld "\${SECRETS%/*}") | cut -c1-10 > "$HERE/modes"; fi`,
    );

    const { output } = await rig.deploy();

    expect(rig.calls()).toEqual([
      expect.stringMatching(/^hyperdrive create --body:file \S+\/release-\w+\/hyperdrive\.json$/u),
    ]);
    expect(readFileSync(join(rig.product.app, "../modes"), "utf8")).toBe(
      "-rw-------\ndrwx------\n",
    );

    const shown = output + rig.product.envsOf("cf") + rig.product.envsOf("git");

    expect(shown).not.toContain("Planted");
    expect(rig.product.envsOf("cf")).not.toContain("DATABASE_OWNER_URL");
  });

  // Such as Ctrl-C.
  it.each(["INT", "TERM", "HUP"])(
    "leaves no password on the disk after the signal %s",
    async (signal) => {
      rig.product.onCf(
        "hyperdrive",
        `if [ "$2" = create ]; then ls "$SECRETS" >> "$HERE/calls"; kill -${signal} $PPID; while kill -0 $PPID 2>/dev/null; do sleep 0.01; done; fi`,
      );

      const { status, output } = await rig.deploy();

      expect(status).toBeNull();
      // It was there. `afterEach` looks whether it is gone.
      expect(rig.calls().at(-1)).toMatch(/^\/.*\/hyperdrive\.json$/u);
      expect(output).not.toContain("Planted");
    },
  );

  // Exit code 2 says that nobody was there.
  it.each([
    ["the answer no", { typed: "no" }, 1],
    ["no answer to --yes, which is only for a release", { args: ["--yes"] }, 2],
    ["a yes and no password", { typed: "yes" }, 2],
    [
      "a yes and an empty password, also with --yes",
      { typed: "yes", secret: "", args: ["--yes"] },
      2,
    ],
  ] as const)("makes nothing after %s", async (_name, options, code) => {
    const { status, output } = await rig.run("deploy-run", options);

    expect(output).toContain("Type yes: ");
    expect({ status, output }).toMatchObject({ status: code });
    expect(output).toContain("Nothing was deployed.");
    expectNothing();
  });

  it("makes nothing in a pipeline with CI=true, asks nothing, and shows no address", async () => {
    const { status, output } = await rig.deploy({ args: ["--yes"], env: { CI: "true" } });

    expect(status).toBe(2);
    expect(output).toContain("is not made yet, so run `vp run deploy` on your own machine");
    expect(output).not.toMatch(/Type yes|localhost|user:/u);
    expectNothing();
  });

  it.each([{ GITHUB_ACTIONS: "true" }, { GITHUB_ACTIONS: "true", CI: "false" }])(
    "sees %j as a pipeline and shows no address",
    async (env) => {
      const maker = makerWith({ ask: askFastCf, env });

      const looked = await maker.look(rig.product.worker, {
        ...rig.api().env,
        DATABASE_OWNER_URL: `postgresql://owner:secret@localhost:${rig.port}/${rig.database}?sslmode=verify-full`,
      });

      expect(isPipeline(env)).toBe(true);
      expect(looked).toEqual({ problems: [], notes: [] });
      expectNothing();
    },
  );

  it("says in deploy:check which command makes it, and makes nothing", async () => {
    const { status, output } = await rig.run("deploy-check");

    expect(status).toBe(1);
    expect(output).toContain(
      `- The Hyperdrive config ${rig.product.worker} is not made yet, so run \`vp run deploy\` on your own machine, which makes it.`,
    );
    expectNothing();
  });

  it("does not take a password from the shell", async () => {
    const { status, stdout, stderr } = await rig.run("deploy-run", {
      typed: "yes",
      env: { APP_ROLE_PASSWORD: PASSWORD },
    });

    expect(status).toBe(2);
    // With no empty line in between.
    expect(stdout).toMatch(/does not show: \n$/u);
    expect(stderr).toBe("Nothing was typed, so nothing was made. Nothing was deployed.\n");
    expectNothing();
  });

  it("asks for the password also when the shell has one, and does not even read that", async () => {
    // A value that was read would be hidden in the address.
    const { output } = await rig.deploy({ env: { APP_ROLE_PASSWORD: "localhost" } });

    expect(output).toContain("- host: localhost\n");
    expect(output).toContain("does not show: ");
    expect(rig.bodies()).toMatchObject([{ origin: { password: PASSWORD } }]);
  });

  it("does not ask while the database cannot be checked", async () => {
    const { status, output } = await rig.deploy({ env: { NODE_EXTRA_CA_CERTS: "" } });

    expect(status).toBe(1);
    expect(output).toContain("The check could not use DATABASE_OWNER_URL");
    expect(output).not.toContain("Type yes");
    expectNothing();
  });

  it("makes nothing in deploy:check with the wrong ID", async () => {
    rig.commitId("harbor");

    const { status, output } = await rig.run("deploy-check");

    expect(status).toBe(1);
    expect(output).toContain("The production Hyperdrive ID is not a real one.");
    expect(output).not.toContain("is not made yet");
  });

  it.each([`${ID}0`, ID.toUpperCase(), "", "0"])(
    "makes nothing with the wrong ID %j",
    async (id) => {
      const database = deployOf(id);

      const checked = await database.check({
        ...rig.api().env,
        DATABASE_OWNER_URL: `postgresql://owner:secret@localhost:${rig.port}/${rig.database}?sslmode=verify-full`,
      });

      expect(database.missing).toBeUndefined();
      expect(checked.problems.join("\n")).toContain(
        "The production Hyperdrive ID is not a real one.",
      );
      expect(checked.problems.join("\n")).not.toContain("is not made yet");
    },
  );
});

describe("a first deploy that does not make a config", () => {
  it("finds one on the second page, and does not ask", async () => {
    rig.api().answer(
      listPath(1),
      Array.from({ length: 100 }, () => ({ id: OTHER_ID, name: "marked" })),
    );
    rig.api().answer(listPath(2), [{ id: ID, name: rig.product.worker }]);

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(output).toContain(found());
    expect(output).not.toContain("Type yes");
    expectNothing();
  });

  it("makes nothing when a file changes while it waits for the password", async () => {
    const { status, output } = await rig.deploy({
      atSecret: () => rig.product.write("settings.ts", "export {};\n"),
    });

    expect(status).toBe(1);
    expect(output).toContain("changed since you were asked");
    expectNothing();
  });

  it("finds one that somebody made while it asked", async () => {
    const { status, output } = await rig.deploy({ atQuestion: () => rig.exists() });

    expect(status).toBe(1);
    expect(output).toContain(found());
    expectNothing();
  });

  it("shows what Cloudflare said without the password, and that nothing was made", async () => {
    rig.realCf();
    rig.api().serve(CREATE, () =>
      Promise.resolve({
        status: 400,
        raw: JSON.stringify({
          success: false,
          errors: [
            {
              code: 2013,
              message: `Invalid database credentials: ${PASSWORD} in ${JSON.stringify(PASSWORD)}`,
            },
          ],
          messages: [],
          result: null,
        }),
      }),
    );

    const { status, output } = await rig.deploy();

    expect(status).toBe(1);
    expect(output).toContain("Invalid database credentials: <APP_ROLE_PASSWORD>");
    expect(output).toContain("Cloudflare said no, so nothing was made. The password or the user");
    expect(output).not.toContain("Planted");
    expect(rig.saved()).toBe(madeText(ZEROS));
  });
});
