import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { DatabaseDeploy } from "../../database/cloudflare.ts";
import { CF } from "../../hosting/cloudflare/cf.ts";
import { liveCloud } from "../../hosting/cloudflare/deploy/live.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";

const worker = {
  name: "harbor",
  domains: [],
  needsPaidPlan: true,
  env: { SESSION_SECRET: { type: "secret" }, APP_ORIGIN: { type: "text", value: "x" } },
};

const database: DatabaseDeploy = {
  missing: undefined,
  secrets: [],
  check: () => Promise.resolve({ problems: [], notes: [], migrateTo: undefined }),
  migrate: () => Promise.resolve(),
  operator: () => ({ ok: false, problem: "No test here runs a command of a person." }),
};

let folder: string;
let printed: string[];

const parts = {
  worker,
  database,
  secrets: ["SESSION_SECRET"],
  print: (line: string) => void printed.push(line),
  cf: CF,
};

beforeEach(() => {
  printed = [];
  folder = mkdtempSync(join(tmpdir(), "live-cloud-"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

// A `cf` that records what it got.
const recordingCf = (exitCode: number): string => {
  const cf = join(folder, "cf");

  writeFileSync(
    cf,
    `#!/bin/bash
printf '%s\\n' "$@" > "${folder}/arguments"
file="\${@: -1}"
cp "$file" "${folder}/uploaded" && ls -l "$file" | cut -c1-10 > "${folder}/mode"
exit ${exitCode}
`,
  );
  chmodSync(cf, 0o755);

  return cf;
};

const read = (file: string) => readFileSync(join(folder, file), "utf8").trim();

const values = () => ({ SESSION_SECRET: `value "of" $it`, OTHER: "not sent" });

describe("shipping with cf", () => {
  it("sends the commit and only the declared secrets, and makes nothing", async () => {
    await liveCloud({ ...parts, cf: recordingCf(0) }).ship("abc123", values());

    expect(read("arguments").split("\n").slice(0, -1)).toEqual([
      "deploy",
      "--mode",
      "production",
      "--prebuilt",
      "--no-provision",
      "--tag",
      "abc123",
      "--message",
      "abc123",
      "--secrets-file",
    ]);
    expect(JSON.parse(read("uploaded"))).toEqual({ SESSION_SECRET: `value "of" $it` });
  });

  it.each([0, 3])("keeps the secrets private and removes them, with exit code %i", async (code) => {
    const temporary = mkdtempSync(join(folder, "tmp-"));

    vi.stubEnv("TMPDIR", temporary);

    const shipped = await liveCloud({ ...parts, cf: recordingCf(code) })
      .ship("abc123", values())
      .then(
        () => true,
        () => false,
      );

    expect(shipped).toBe(code === 0);
    expect(read("arguments")).toContain(temporary);
    expect(read("mode")).toBe("-rw-------");
    expect(readdirSync(temporary)).toEqual([]);
  });
});

it("says that a check of the database broke, and does not say that it is missing", async () => {
  const broken = { ...database, check: () => Promise.reject(new Error("A file is wrong.")) };

  expect(await liveCloud({ ...parts, database: broken }).findDatabase({})).toEqual({
    missing: undefined,
    problems: ["A file is wrong."],
    notes: [],
    migrateTo: undefined,
  });
});

const refusal = (status: number, ...errors: ReadonlyArray<{ code: number; message: string }>) => ({
  status,
  raw: JSON.stringify({ success: false, errors, messages: [], result: null }),
});

const CHANGED = { code: 10_220, message: "The following secrets have changed: A_KEY" };
const GONE = { code: 10_064, message: "The bucket is gone." };

// The real `cf` command, against a server here in place of Cloudflare.
describe("the versions of the Worker", () => {
  const cloud = liveCloud(parts);

  const VERSIONS = "/workers/workers/harbor/versions?per_page=100";
  const DEPLOYMENTS = "/workers/scripts/harbor/deployments";

  let api: CloudflareApi;

  beforeEach(async () => {
    api = await startCloudflareApi();
  });

  afterEach(() => api.stop());

  it("have their commit, and say which ones answer visitors", async () => {
    api.answer(DEPLOYMENTS, {
      deployments: [
        { versions: [{ version_id: "b", percentage: 100 }] },
        { versions: [{ version_id: "a", percentage: 100 }] },
      ],
    });
    api.answer(VERSIONS, [
      { id: "b", number: 2, annotations: { "workers/tag": "abc123" } },
      { id: "a", number: 1 },
    ]);

    expect(await cloud.versions(api.env)).toEqual([
      { id: "b", commit: "abc123", live: true },
      { id: "a", commit: undefined, live: false },
    ]);
  });

  it("have the one that answers, also when it is older than the list", async () => {
    api.answer(DEPLOYMENTS, { deployments: [{ versions: [{ version_id: "old" }] }] });
    api.answer(VERSIONS, [{ id: "b" }]);

    expect(await cloud.versions(api.env)).toEqual([
      { id: "b", commit: undefined, live: false },
      { id: "old", commit: undefined, live: true },
    ]);
  });

  it.each([
    [DEPLOYMENTS, { deployments: [] }],
    [VERSIONS, [{ id: "b" }]],
  ])("are unknown when only %s knows the Worker", async (path, answer) => {
    api.answer(path, answer);

    await expect(cloud.versions(api.env)).rejects.toThrow("cf could not list the versions");
  });

  it("are none for a Worker that does not exist", async () => {
    expect(await cloud.versions(api.env)).toEqual([]);
  });

  it("are unknown, and not none, when Cloudflare gives no usable answer", async () => {
    api.answer(DEPLOYMENTS, { deployments: [] });
    api.answer(VERSIONS, "nothing");

    await expect(cloud.versions(api.env)).rejects.toThrow("cf could not list the versions");
    await expect(
      cloud.versions({ ...api.env, CLOUDFLARE_API_BASE_URL: "http://127.0.0.1:1/client/v4" }),
    ).rejects.toThrow("cf could not list the versions");
  });

  // What Cloudflare got, and whether it came with the bypass.
  const heardWith = (answer: () => { status: number; result?: string; raw?: string }) => {
    const heard: { force: boolean; method: string | undefined; body: unknown }[] = [];

    for (const [path, force] of [
      [DEPLOYMENTS, false],
      [`${DEPLOYMENTS}?force=true`, true],
    ] as const) {
      api.serve(path, async ({ method, body }) => {
        heard.push({ force, method, body: JSON.parse(body) });

        return answer();
      });
    }

    return heard;
  };

  it.each([
    ["checked", false],
    ["bypassed", true],
  ] as const)("go in front of every visitor, %s", async (checks, force) => {
    const heard = heardWith(() => ({ status: 200, result: "done" }));

    expect(await cloud.putLive("a", checks, api.env)).toEqual({ kind: "live" });
    expect(heard).toEqual([
      {
        force,
        method: "POST",
        body: { strategy: "percentage", versions: [{ version_id: "a", percentage: 100 }] },
      },
    ]);
  });

  it.each([
    ["only for a changed secret", [CHANGED], { kind: "secrets-changed", says: CHANGED.message }],
    ["for another reason", [GONE], { kind: "refused", says: GONE.message }],
    [
      "for a changed secret and another reason",
      [GONE, CHANGED],
      { kind: "refused", says: `${GONE.message} ${CHANGED.message}` },
    ],
  ])("do not go back when Cloudflare refuses %s", async (_name, errors, refused) => {
    heardWith(() => refusal(400, ...errors));

    expect(await cloud.putLive("a", "checked", api.env)).toEqual(refused);
  });

  it("are unknown, and not refused, when the write gets no clear answer", async () => {
    heardWith(() => refusal(503, { code: 10_000, message: "Try later." }));

    await expect(cloud.putLive("a", "checked", api.env)).rejects.toThrow(/^Try later\.$/u);
    await expect(
      cloud.putLive("a", "checked", {
        ...api.env,
        CLOUDFLARE_API_BASE_URL: "http://127.0.0.1:1/client/v4",
      }),
    ).rejects.toThrow(Error);
  });

  it("come the newest first, in whatever order Cloudflare gives them", async () => {
    const tag = { annotations: { "workers/tag": "abc123" } };

    api.answer(DEPLOYMENTS, { deployments: [] });
    api.answer(VERSIONS, [
      { id: "older", number: 9, ...tag },
      { id: "newest", number: 10, ...tag },
    ]);

    expect((await cloud.versions(api.env)).map(({ id }) => id)).toEqual(["newest", "older"]);

    // Without the numbers, only Cloudflare can know.
    api.answer(VERSIONS, [
      { id: "b", ...tag },
      { id: "a", number: 3, ...tag },
    ]);

    expect((await cloud.versions(api.env)).map(({ id }) => id)).toEqual(["b", "a"]);
  });

  it("say why Cloudflare does not list them", async () => {
    api.answer(DEPLOYMENTS, { deployments: [] });
    api.serve(VERSIONS, async () => ({ status: 403, message: "This token has no right." }));

    await expect(cloud.versions(api.env)).rejects.toThrow(
      "cf could not list the versions of the Worker. This token has no right.",
    );
  });
});
