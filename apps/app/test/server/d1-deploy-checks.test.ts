import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { databaseFor } from "../../database/d1/cloudflare/binding.ts";
import {
  idProblems,
  missingDatabase,
  missingMigrations,
} from "../../database/d1/cloudflare/deploy-checks.ts";
import { deployOf } from "../../database/d1/cloudflare/deploy.ts";
import made from "../../database/d1/cloudflare/made.json" with { type: "json" };
import { migrationFiles, MIGRATIONS_DIR } from "../../database/d1/migrations.ts";
import { CF } from "../../hosting/cloudflare/cf.ts";
import { operate } from "../../hosting/operator.ts";
import { placeholderProblems } from "../../scripts/placeholders.ts";
import { PLACEHOLDERS } from "../../scripts/placeholders.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";

// Each one starts the real `cf`, some of them many times.
vi.setConfig({ testTimeout: 30_000 });

const ID = "5b0c6a1e-7d3f-4c52-9a86-0f1e2d3c4b5a";

describe("the production D1 ID", () => {
  it("is missing while it is all zeros, which is no problem to repair", async () => {
    const database = deployOf("00000000-0000-0000-0000-000000000000");

    expect(database.missing).toEqual({
      what: "D1 database",
      fix: "The production D1 ID is empty. Run `vp run deploy` on your own machine to make the database, then commit database/d1/cloudflare/made.json.",
    });
    expect((await database.check({})).problems).toEqual([]);
    await expect(database.migrate({}, () => {})).rejects.toThrow("The production D1 ID is empty.");
  });

  // Or a release would make a second database next to the one that a person meant.
  it.each(["harbor-db", "", "0", "00000000000000000000000000000000"])(
    "is wrong, and not missing, when it is %j",
    async (id) => {
      const database = deployOf(id);

      expect(database.missing).toBeUndefined();
      expect((await database.check({})).problems).toEqual([
        "The production D1 ID is not a real one. Put the ID of the database in database/d1/cloudflare/made.json.",
      ]);
      await expect(database.migrate({}, () => {})).rejects.toThrow("is not a real one");
    },
  );

  it("passes when it is real", () => {
    expect(idProblems(ID)).toEqual([]);
    expect(missingDatabase(ID)).toBeUndefined();
    expect(placeholderProblems({ DB: { type: "d1", id: ID } })).toEqual([]);
    expect(placeholderProblems({ DB: { type: "d1", id: PLACEHOLDERS[1] } })).toHaveLength(1);
  });

  it.each(["sign-out-everyone", "run-job-again"])("gives %s no way in", async (command) => {
    const io = { args: [command, "--yes"], ask: async () => "yes" };

    expect(await operate(io, deployOf(ID).operator({}))).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: expect.stringMatching(
        /^This command cannot reach a D1 database.*nothing changed.*\n$/u,
      ),
    });
  });

  it("is the one in made.json, where the Worker reads it", () => {
    expect(databaseFor("production").binding.id).toBe(made.id);
  });
});

it("lets Cloudflare run the Worker near the database", () => {
  expect(databaseFor("production").worker.placement).toEqual({ mode: "smart" });
});

it("names a file that never ran on a local database, as the check of a copy asks", async () => {
  const folder = mkdtempSync(join(tmpdir(), "d1-missing-"));
  const files = join(folder, "files");
  const local = ["--local", "--persist-to", join(folder, "state")];
  const names = migrationFiles().map(({ name }) => name);

  try {
    mkdirSync(files);

    for (const name of names.slice(0, -1)) {
      copyFileSync(join(MIGRATIONS_DIR, name), join(files, name));
    }

    execFileSync(CF, ["d1", "migrations", "apply", ID, ...local, "--dir", files], {
      stdio: "ignore",
    });

    expect(await missingMigrations(ID, names, local)).toEqual(names.slice(-1));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 30_000);

// The real `cf` command, against a server here in place of Cloudflare.
describe("a deploy to D1", () => {
  let api: CloudflareApi;
  let printed: string[];
  // How many requests Cloudflare had when each line was printed.
  let askedBefore: number[];

  beforeEach(async () => {
    api = await startCloudflareApi();
    printed = [];
    askedBefore = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => {
      printed.push(line);
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await api.stop();
  });

  const print = (line: string) => {
    printed.push(line);
    askedBefore.push(api.asked().length);
  };

  const answerRows = (query: string, names: ReadonlyArray<string>) => {
    api.answer(
      `/d1/database/${ID}/raw`,
      [
        {
          results: { columns: ["name"], rows: names.map((name) => [name]) },
          success: true,
          meta: {},
        },
      ],
      query,
    );
  };

  // What Cloudflare answers when each file runs, and what the database holds after that.
  const answerMigrations = (applied: ReadonlyArray<{ readonly name: string }>) => {
    api.answer(`/d1/database/${ID}/query`, [{ results: [], success: true, meta: {} }]);
    answerRows("sqlite_master", ["d1_migrations"]);
    answerRows(
      "FROM d1_migrations",
      applied.map(({ name }) => name),
    );
  };

  // A new database has no table of migrations.
  const answerNew = () => {
    answerRows("sqlite_master", []);
  };

  const exists = () => {
    api.answer(`/d1/database/${ID}`, { uuid: ID, name: "harbor" });
  };

  const queries = () => api.asked().filter((path) => path.endsWith("/query"));

  it("needs a database that exists", async () => {
    const { check } = deployOf(ID);

    expect((await check(api.env)).problems).toEqual([
      `cf could not read the D1 database ${ID}. Check the ID, and give the API token D1 Write.`,
    ]);

    api.answer(`/d1/database/${ID}`, { uuid: ID, name: "harbor", version: "production" });
    answerMigrations(migrationFiles());
    expect((await check(api.env)).problems).toEqual([]);
  });

  it.each([
    { message: "marked" },
    { uuid: "0d9c1b2a-7d3f-4c52-9a86-0f1e2d3c4b5a", name: "marked" },
  ])("refuses an answer about something else: %j", async (answer) => {
    api.answer(`/d1/database/${ID}`, answer);

    const { problems } = await deployOf(ID).check(api.env);

    expect(problems).toHaveLength(1);
    expect([...problems, ...printed].join("\n")).not.toContain("marked");
  });

  it("says that it did not look when it has no token", async () => {
    expect(await deployOf(ID).check({})).toEqual({
      problems: [],
      notes: [expect.stringMatching(/^Not checked: /u)],
      migrateTo: migrationFiles().at(-1)?.name,
    });
    expect(printed).toEqual([]);
    expect(api.asked()).toEqual([]);
  });

  it("prints where the database was before the first migration", async () => {
    api.answer(`/d1/database/${ID}/time_travel/bookmark`, { bookmark: "00000085-marked" });
    answerMigrations(migrationFiles());

    await deployOf(ID).migrate(api.env, print);

    // Printed before the first request that can write, so it is in the log also when a migration breaks.
    expect(printed[0]).toContain("time-travel restore");
    expect(api.asked().slice(0, askedBefore[0]).at(-1)).toMatch(/bookmark$/u);
    expect(
      api
        .asked()
        .slice(0, askedBefore[0])
        .filter((path) => path.endsWith("/query")),
    ).toEqual([]);
    expect(queries().length).toBeGreaterThanOrEqual(migrationFiles().length);
    expect(printed.join("\n")).toContain(`restore ${ID} --bookmark 00000085-marked`);
  });

  it("migrates without a bookmark too, and prints the time in its place", async () => {
    answerMigrations(migrationFiles());

    await deployOf(ID).migrate(api.env, print);

    expect(printed.join("\n")).toMatch(/--timestamp \d{4}-\d\d-\d\dT/u);
    expect(queries().length).toBeGreaterThanOrEqual(migrationFiles().length);
  });

  it.each(["", " ", "0000 0085", "00000085;id", "$(id)", "--help"])(
    "never puts the bookmark %j in a command, and prints the time",
    async (bookmark) => {
      api.answer(`/d1/database/${ID}/time_travel/bookmark`, { bookmark });
      answerMigrations(migrationFiles());

      await deployOf(ID).migrate(api.env, print);

      expect(printed.join("\n")).toMatch(/restore [\w-]+ --timestamp \d{4}-\d\d-\d\dT[\d:.]+Z$/mu);
    },
  );

  it("stops when one file fails and the next ones pass, though cf exits with 0", async () => {
    const [failed, ...others] = migrationFiles();

    answerNew();

    // The first line comes right before the first file runs.
    const run = deployOf(ID).migrate(api.env, () => {
      answerMigrations(others);
      api.answer(
        `/d1/database/${ID}/query`,
        [{ results: [], success: false, meta: {} }],
        failed?.name,
      );
    });

    await expect(run).rejects.toThrow(
      `The database does not have these migrations: ${failed?.name}.`,
    );
  });

  it.each([
    ["the list of tables is refused", () => {}],
    [
      "the table is there, and its rows are refused",
      () => answerRows("sqlite_master", ["d1_migrations"]),
    ],
  ])("sends nothing when it cannot see which migrations ran: %s", async (_name, set) => {
    exists();
    api.answer(`/d1/database/${ID}/query`, [{ results: [], success: true, meta: {} }]);
    set();

    expect((await deployOf(ID).check(api.env)).problems).toEqual([
      expect.stringContaining("cf could not read the list"),
    ]);
    await expect(deployOf(ID).migrate(api.env, print)).rejects.toThrow(
      "cf could not read the list",
    );
    expect(queries()).toEqual([]);
  });

  it("sends nothing to a database that is ahead of this commit", async () => {
    exists();
    answerMigrations([...migrationFiles(), { name: "9999_later.sql" }]);

    expect((await deployOf(ID).check(api.env)).problems).toEqual([
      expect.stringContaining("9999_later.sql was applied, but the file is gone."),
    ]);
    await expect(deployOf(ID).migrate(api.env, print)).rejects.toThrow("9999_later.sql");
    expect(queries()).toEqual([]);
  });

  it("names the newest migration until the database has them all", async () => {
    const files = migrationFiles();
    const newest = { problems: [], notes: [], migrateTo: files.at(-1)?.name };

    exists();
    answerNew();
    expect(await deployOf(ID).check(api.env)).toEqual(newest);

    answerMigrations(files.slice(0, -1));
    expect(await deployOf(ID).check(api.env)).toEqual(newest);

    answerMigrations(files);
    expect(await deployOf(ID).check(api.env)).toEqual({ ...newest, migrateTo: undefined });
    expect(queries()).toEqual([]);
  });

  it("says how far it came when a migration fails", async () => {
    answerNew();

    await expect(deployOf(ID).migrate(api.env, print)).rejects.toThrow(
      `cf could not apply the D1 migrations. The database does not have these migrations: ${migrationFiles()[0]?.name}, `,
    );
  });
});
