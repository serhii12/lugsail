import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import { checkPlan, PLAN_NOT_CHECKED } from "../../hosting/cloudflare/deploy-plan.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";

let api: CloudflareApi;

beforeEach(async () => {
  api = await startCloudflareApi();
});

afterEach(() => api.stop());

const subscription = (id: string, state = "Paid", is_contract = false) => ({
  state,
  rate_plan: { id, is_contract },
});

const NOTE = { problems: [], notes: [PLAN_NOT_CHECKED] };

it.each([["WORKERS_PAID"], ["workers_paid"], ["PARTNERS_WORKERS_SS"]])(
  "is fine with %s",
  async (id) => {
    api.answer("/subscriptions", [subscription("free"), subscription(id)]);

    expect(await checkPlan(api.env)).toEqual({ problems: [], notes: [] });
  },
);

it.each([
  ["nothing", []],
  ["a plan of a zone", [subscription("pro")]],
  ["a Workers plan that ended", [subscription("WORKERS_PAID", "Cancelled")]],
])("is a problem with %s", async (_name, subscriptions) => {
  api.answer("/subscriptions", subscriptions);

  expect(await checkPlan(api.env)).toEqual({
    problems: [expect.stringContaining("has no Workers Paid plan")],
    notes: [],
  });
});

it.each([
  ["a contract", [subscription("enterprise", "Paid", true)]],
  ["a payment that is late", [subscription("WORKERS_PAID", "AwaitingPayment")]],
  ["an answer that nobody knows", "nothing"],
])("is left to a person with %s", async (_name, subscriptions) => {
  api.answer("/subscriptions", subscriptions);

  expect(await checkPlan(api.env)).toEqual(NOTE);
});

it("is left to a person when the token may not look, or there is none", async () => {
  expect(await checkPlan(api.env)).toEqual(NOTE);
  expect(api.asked()).toHaveLength(1);
  expect(await checkPlan({})).toEqual(NOTE);
  expect(api.asked()).toHaveLength(1);
});
