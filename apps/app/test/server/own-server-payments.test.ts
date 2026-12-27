import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { localStripe } from "../../hosting/local-stripe.ts";
import type { OwnServerEnv } from "../../hosting/own-server/env.ts";
import { readSettings } from "../../hosting/own-server/env.ts";
import { openServer } from "../../hosting/own-server/server.ts";
import { readProblem } from "../../src/client/problem.ts";
import { localApp, localEmail, localJobs, localPayments } from "../../src/server/e2e/app.ts";
import { captureEvents } from "../support/logs.ts";
import { createPostgres } from "../support/postgres.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORIGIN = "http://localhost:4173";

let database: Awaited<ReturnType<typeof createPostgres>>;
let server: ReturnType<typeof openServer>;

beforeAll(async () => {
  database = await createPostgres();
});

afterAll(() => database.dispose());

beforeEach(() => {
  captureEvents();
  server = openServer({
    program: {
      mode: "e2e",
      email: localEmail,
      payments: localPayments,
      jobs: localJobs,
      env: { ...localStripe("e2e", {}), RESEND_API_KEY: "local" },
      appOn: (host) => localApp<OwnServerEnv>(host),
    },
    settings: readSettings({ DATABASE_URL: database.app }),
    files: { fetch: () => Promise.resolve(new Response(null, { status: 404 })) },
    tracing: null,
  });
});

afterEach(async () => {
  await server.close();
  vi.restoreAllMocks();
});

const call = (path: string, init?: RequestInit) =>
  server.answer(new Request(new URL(path, ORIGIN), init), "127.0.0.1");

const textOf = async (path: string) => (await call(path)).text();

const order = async () => {
  const answer = await call("/__e2e/api/public/prints", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": crypto.randomUUID(),
      "x-pay-with": "checkout",
    },
    body: JSON.stringify({ name: "Ana" }),
  });

  const problem = readProblem(JSON.parse(await answer.text()));

  if (problem === null || !("payment" in problem)) {
    throw new Error("The answer does not say where to pay");
  }

  return problem.payment;
};

// The schedule never starts here, so only the webhook can have started the jobs.
it("makes and mails what was paid for as soon as the webhook comes", async () => {
  const { id, payAt } = await order();

  expect((await call(payAt, { method: "POST" })).status).toBe(303);

  await vi.waitFor(async () => expect(await textOf("/__e2e/mail")).toContain("ana@example.com"), {
    timeout: 30_000,
    interval: 200,
  });
  expect(JSON.parse(await textOf(`/api/public/orders?id=${id}`))).toMatchObject({ status: "paid" });
  expect(await textOf(`/__e2e/api/public/prints?id=${id}`)).toContain("Print for Ana");
  expect(await textOf("/__e2e/mail/0")).toContain(`/__e2e/order?id=${id}`);
});

it("refuses an event that Stripe did not sign", async () => {
  const { id } = await order();

  const answer = await call("/api/stripe/webhook", {
    method: "POST",
    headers: { "stripe-signature": `t=${Math.floor(Date.now() / 1_000)},v1=${"0".repeat(64)}` },
    body: "{}",
  });

  expect([answer.status, await answer.text()]).toEqual([400, ""]);
  expect(JSON.parse(await textOf(`/api/public/orders?id=${id}`))).toMatchObject({ status: "open" });
});
