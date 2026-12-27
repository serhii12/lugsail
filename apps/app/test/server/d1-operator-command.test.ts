import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { liveServices } from "../../database/d1/cloudflare/composition.ts";
import { createApp } from "../../src/server/app/app.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";
import { createProduct, type Product, SECRETS } from "../support/cloudflare-product.ts";
import { ID, MADE, madeText, ZEROS } from "../support/d1-deploy.ts";
import { failedJobsOn, holdToolsOn } from "../support/d1-failed-jobs.ts";
import { type D1Rest, serveD1 } from "../support/d1-rest.ts";
import { createD1 } from "../support/d1.ts";
import { requestsTo } from "../support/requests.ts";
import { testApp } from "../support/server.ts";

// Each one starts the real command, in a project on D1.
vi.setConfig({ testTimeout: 30_000 });

let database: Awaited<ReturnType<typeof createD1>>;
let api: CloudflareApi;
let rest: D1Rest;
let product: Product;

beforeAll(async () => {
  database = await createD1();
  api = await startCloudflareApi();
  rest = serveD1(api, ID, () => database.db, SECRETS.CLOUDFLARE_API_TOKEN);
  product = createProduct(api.env, "d1");
}, 30_000);

afterAll(async () => {
  product.remove();
  await api.stop();
  await database.dispose();
});

beforeEach(() => {
  rest.forget();
  product.write(MADE, madeText(ID));
});

const { read } = holdToolsOn(() => database.db);

const { failedJob } = failedJobsOn(() => database.db);

it("signs out everyone, and leaves access tokens", async () => {
  await database.db.prepare("DELETE FROM sessions").run();

  const { dependencies, idp } = testApp();
  const services = () => liveServices({ DB: database.db });
  const { send, signedIn } = requestsTo(createApp({ ...dependencies, services }), idp);
  const people = [await signedIn("ana", "session"), await signedIn("ana", "token")];

  await send("/auth/login");

  const statuses = () =>
    Promise.all(people.map(async (headers) => (await send("/api/v1/me", { headers })).status));

  expect(await statuses()).toEqual([200, 200]);

  const { status, stdout } = await product.run("operator", {
    args: ["sign-out-everyone"],
    typed: "yes",
  });

  expect({ status, result: JSON.parse(stdout) }).toEqual({
    status: 0,
    result: {
      sessions: 1,
      signIns: expect.any(Number),
      accessTokens: "valid-until-they-expire",
    },
  });
  expect(await statuses()).toEqual([401, 200]);
  expect(await database.db.prepare("SELECT count(*) AS n FROM login_attempts").first("n")).toBe(0);
});

it("runs a failed job again, with its ID from stdin and in no output", async () => {
  const { id, isTaken } = await failedJob();

  const { status, output, stdout } = await product.run("operator", {
    args: ["run-job-again"],
    first: `${id}\n`,
    typed: "yes",
  });

  expect({ status, output }).toMatchObject({ status: 0 });
  expect(stdout).toBe(`{"ref":"${id.slice(0, 8)}","window":"kept"}\n`);
  expect(output).not.toContain(id);
  expect(await isTaken()).toBe(true);
});

it.each([
  ["a refused token", 403, true],
  ["a wrong token", 401, true],
  ["an outage", 500, false],
  ["another refusal", 400, false],
])("shows nothing of the answer after %s", async (_name, status, isDenied) => {
  const { id } = await failedJob();
  const secret = SECRETS.CLOUDFLARE_API_TOKEN;

  rest.before("UPDATE job_steps", async () => ({
    status,
    message: `${secret} may not touch ${id}`,
  }));

  const ended = await product.run("operator", {
    args: ["run-job-again", "--yes"],
    first: `${id}\n`,
  });

  expect(ended).toMatchObject({ status: 1, stdout: "" });
  expect(ended.stderr).toContain("It did not finish.");
  expect(ended.stderr.includes("Give it D1 Write")).toBe(isDenied);
  expect(ended.output).not.toContain(secret);
  expect(ended.output).not.toContain(id);
  expect(await read(id)).toMatchObject({ status: "failed", tries: 1 });
});

it.each([
  ["no token", ID, { CLOUDFLARE_API_TOKEN: "" }, "CLOUDFLARE_API_TOKEN has no value."],
  ["no account", ID, { CLOUDFLARE_ACCOUNT_ID: "" }, "CLOUDFLARE_ACCOUNT_ID has no value."],
  ["no database yet", ZEROS, {}, "The production D1 ID is empty."],
  ["a wrong database ID", "harbor-db", {}, "The production D1 ID is not a real one."],
])("says why not before it asks or calls, with %s", async (_name, made, env, reason) => {
  const before = api.asked().length;

  product.write(MADE, madeText(made));

  const ended = await Promise.all(
    ["sign-out-everyone", "run-job-again"].map((command) =>
      product.run("operator", { args: [command], env, first: "an-id\n", typed: "yes" }),
    ),
  );

  for (const { status, stdout, stderr, output } of ended) {
    expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
    // One line, so there was no question.
    expect(stderr.startsWith(reason) && stderr.indexOf("\n") === stderr.length - 1).toBe(true);
    expect(output).not.toContain(SECRETS.CLOUDFLARE_API_TOKEN);
  }

  expect(api.asked()).toHaveLength(before);
});
