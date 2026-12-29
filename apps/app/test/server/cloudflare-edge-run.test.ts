import { execFile } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { PLACEHOLDERS } from "../../scripts/placeholders.ts";
import { copyApp } from "../support/app-copy.ts";
import { EDGE_TOKEN, startZoneApi, type ZoneApi } from "../support/cloudflare-zone-api.ts";

vi.setConfig({ testTimeout: 30_000 });

const [DOMAIN = "", PROJECT = ""] = PLACEHOLDERS;

let app: string;
let api: ZoneApi;

beforeEach(async () => {
  app = copyApp();
  api = await startZoneApi({ name: "harbor.example", theirs: ["mine"] });

  const config = join(app, "cloudflare.config.ts");

  const text = readFileSync(config, "utf8").replace(
    /(?<=production: \{\s+name: )"[^"]*"/u,
    '"harbor"',
  );

  writeFileSync(config, text.replaceAll(DOMAIN, "harbor.example"));
});

afterEach(async () => {
  await api.stop();
  rmSync(app, { recursive: true, force: true });
});

// Not a synchronous one, because the API answers from this process.
const run = (args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = api.env) =>
  new Promise<{ status: number | string | null | undefined; output: string }>((resolve) => {
    execFile(
      process.execPath,
      ["hosting/cloudflare/deploy-edge.ts", ...args],
      { cwd: app, env: { PATH: process.env["PATH"], ...env } },
      (error, stdout, stderr) => {
        resolve({ status: error === null ? 0 : error.code, output: stdout + stderr });
      },
    );
  });

it("prints the rules for the dashboard with no token, and asks nobody", async () => {
  const { status, output } = await run(["--print"], {
    CLOUDFLARE_API_BASE_URL: api.env["CLOUDFLARE_API_BASE_URL"] ?? "",
  });

  expect(status).toBe(0);
  expect(output.match(/^edge_\w+(?=:)/gmu)).toEqual([
    "edge_scanners_harbor",
    "edge_empty_user_agent_harbor",
    "edge_machines_harbor",
  ]);
  expect(output.match(/^lower\(http\.host\) eq "app\.harbor\.example" and /gmu)).toHaveLength(3);
  expect(output.match(/^Action: .*$/gmu)).toEqual([
    "Action: Block",
    "Action: Managed Challenge",
    "Action: Skip, and tick only Browser Integrity Check",
  ]);
  expect(api.asked()).toEqual([]);
});

it("shows what differs and writes nothing, until --put", async () => {
  const before = await run([]);

  expect(before.status).toBe(0);
  expect(before.output).toContain("not from this repo: 1.");
  expect(before.output).toContain(
    "- Add: edge_scanners_harbor, edge_empty_user_agent_harbor, edge_machines_harbor",
  );
  expect(api.writes()).toBe(0);

  expect((await run(["--put"])).status).toBe(0);
  expect(api.names()).toEqual([
    "mine",
    "edge_scanners_harbor",
    "edge_empty_user_agent_harbor",
    "edge_machines_harbor",
  ]);
  expect((await run([])).output).toContain("The zone holds the rules of this repo.");
});

it("shows no token, whatever Cloudflare says", async () => {
  api.breakAt("refuses");

  const { status, output } = await run(["--put"]);

  expect(status).toBe(1);
  expect(output).toContain("Cloudflare refused the rule edge_scanners_harbor.");
  expect(output).toContain("<CLOUDFLARE_EDGE_TOKEN>");
  expect(output).not.toContain(EDGE_TOKEN);
});

it("says that the rules do not fit, with and without --put, and writes nothing", async () => {
  await api.stop();
  api = await startZoneApi({ name: "harbor.example", theirs: ["a", "b", "c"] });

  const [preview, put] = await Promise.all([run([]), run(["--put"])]);
  const noRoom = put.output.split("Stopped. ")[1] ?? "";

  expect(noRoom).toContain("would need 6 custom rules, and its plan has room for 5.");
  expect(noRoom).toContain("Remove rules on the zone that you do not need");
  expect(put.status).toBe(1);
  expect(put.output).toContain("No change is confirmed.");
  expect(preview.status).toBe(0);
  expect(preview.output).toContain(`"vp run edge --put" would write nothing. ${noRoom}`);
  expect(preview.output).toContain("- Add: edge_scanners_harbor, ");
  expect(preview.output).not.toContain("would do this");
  expect(api.writes()).toBe(0);
});

it("says why Cloudflare refused a rule, also when the zone is full by then", async () => {
  api.breakAt("fills-up-and-refuses");

  const { status, output } = await run(["--put"]);

  expect(status).toBe(1);
  expect(output).toContain("Cloudflare refused the rule edge_scanners_harbor.");
  expect(output).toContain("not valid");
  expect(output).toContain("and its plan has room for 5.");
  expect(output).not.toContain(EDGE_TOKEN);
});

it("stops in an outage, and says to try again", async () => {
  api.breakAt("outage");

  const answers = await Promise.all([run([]), run(["--put"])]);

  for (const { status, output } of answers) {
    expect(status).toBe(1);
    expect(output).toContain("Try again in a few minutes.");
  }

  expect(api.writes()).toBe(0);
});

it("names what is missing, and asks nobody", async () => {
  const { status, output } = await run(["--put"], {});

  expect(status).toBe(1);
  expect(output).toContain("CLOUDFLARE_EDGE_TOKEN has no value.");
  expect(output).toContain("CLOUDFLARE_ZONE_ID must be the ID of the zone");

  const both = await run(["--print", "--put"]);

  expect(both).toMatchObject({ status: 1, output: "Use --print or --put, not both.\n" });
  expect(api.asked()).toEqual([]);
});

it.each([
  ["hostname", '"app.harbor.example"', `"app.${DOMAIN}"`, DOMAIN],
  ["name", 'name: "harbor"', `name: "${PROJECT}"`, PROJECT],
])("puts nothing while the %s is the placeholder", async (_what, real, placeholder, named) => {
  const config = join(app, "cloudflare.config.ts");

  writeFileSync(config, readFileSync(config, "utf8").replaceAll(real, placeholder));

  const { status, output } = await run(["--put"]);

  expect(status).toBe(1);
  expect(output).toContain(`still has the placeholder "${named}"`);
  expect(api.asked()).toEqual([]);
});

it("has a token that no workflow knows", () => {
  const root = join(import.meta.dirname, "../../../..");

  expect(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")).not.toContain(
    "CLOUDFLARE_EDGE_TOKEN",
  );
});
