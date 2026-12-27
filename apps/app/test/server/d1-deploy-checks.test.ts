import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { databaseFor } from "../../database/d1/cloudflare/binding.ts";
import { idProblems } from "../../database/d1/cloudflare/deploy-checks.ts";
import { deploy, deployOf } from "../../database/d1/cloudflare/deploy.ts";
import { migrationFiles } from "../../database/d1/migrations.ts";
import { placeholderProblems } from "../../scripts/placeholders.ts";
import { PLACEHOLDERS } from "../../scripts/placeholders.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";

const ID = "5b0c6a1e-7d3f-4c52-9a86-0f1e2d3c4b5a";

describe("the production D1 ID", () => {
  it.each(["00000000-0000-0000-0000-000000000000", "harbor-db"])("is not %j", (id) => {
    expect(idProblems(id)).toEqual([
      "The production D1 ID is not a real one. Create the database, then put its ID in database/d1/cloudflare/binding.ts.",
    ]);
  });

  it("passes when it is real", () => {
    expect(idProblems(ID)).toEqual([]);
    expect(placeholderProblems({ DB: { type: "d1", id: ID } })).toEqual([]);
    expect(placeholderProblems({ DB: { type: "d1", id: PLACEHOLDERS[1] } })).toHaveLength(1);
  });

  it("is checked where the Worker reads it", async () => {
    const { id } = databaseFor("production").binding;

    expect(await deploy.deployProblems({})).toEqual(idProblems(id ?? ""));
  });
});

it("lets Cloudflare run the Worker near the database", () => {
  expect(databaseFor("production").worker.placement).toEqual({ mode: "smart" });
});

// The real `cf` command, against a server here in place of Cloudflare.
describe("a deploy to D1", () => {
  let api: CloudflareApi;
  let printed: string[];

  beforeEach(async () => {
    api = await startCloudflareApi();
    printed = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void printed.push(line));

    for (const [name, value] of Object.entries(api.env)) {
      vi.stubEnv(name, value);
    }
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await api.stop();
  });

  it("needs a database that exists", async () => {
    const { deployProblems } = deployOf(ID);

    expect(await deployProblems(api.env)).toEqual([
      `cf could not read the D1 database ${ID}. Check the ID, and give the API token D1 Write.`,
    ]);

    api.answer(`/d1/database/${ID}`, { uuid: ID, name: "harbor", version: "production" });
    expect(await deployProblems(api.env)).toEqual([]);
  });

  it("says that it did not look when it has no token", async () => {
    expect(await deployOf(ID).deployProblems({})).toEqual([]);
    expect(printed).toEqual([expect.stringMatching(/^Not checked: /u)]);
    expect(api.asked()).toEqual([]);
  });

  it("prints where the database was before the first migration", async () => {
    api.answer(`/d1/database/${ID}/time_travel/bookmark`, { bookmark: "00000085-marked" });
    api.answer(`/d1/database/${ID}/query`, [{ results: [], success: true, meta: {} }]);

    await deployOf(ID).migrate();

    const [first, ...others] = api.asked();

    expect(first).toBe(`/d1/database/${ID}/time_travel/bookmark`);
    expect(others.length).toBeGreaterThanOrEqual(migrationFiles().length);
    expect(printed.join("\n")).toContain(`restore ${ID} --bookmark 00000085-marked`);
  });

  it("migrates without a bookmark too, and prints the time in its place", async () => {
    api.answer(`/d1/database/${ID}/query`, [{ results: [], success: true, meta: {} }]);

    await deployOf(ID).migrate();

    expect(printed.join("\n")).toMatch(/--timestamp \d{4}-\d\d-\d\dT/u);
  });

  it("stops when a migration fails", async () => {
    await expect(deployOf(ID).migrate()).rejects.toThrow("cf could not apply the D1 migrations.");
  });
});
