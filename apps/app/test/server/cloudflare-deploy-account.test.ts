import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { checkAccount } from "../../hosting/cloudflare/deploy-account.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";

// A .invalid name never resolves, so no DNS record stands in the way.
const WORKER = { name: "harbor", domains: ["app.harbor.invalid"] };

const DOMAINS = "/workers/domains?hostname=app.harbor.invalid";
const PLANS = "/subscriptions?per_page=50";

const plan = (name: string, state = "Paid", isContract = false) => ({
  state,
  rate_plan: { public_name: name, is_contract: isContract },
});

let api: CloudflareApi;

beforeEach(async () => {
  api = await startCloudflareApi();
  api.answer(DOMAINS, []);
  api.answer(PLANS, [plan("Workers Paid")]);
});

afterEach(async () => {
  await api.stop();
});

const problems = async () => (await checkAccount(WORKER, api.env)).problems;

const notes = async (about: string) =>
  (await checkAccount(WORKER, api.env)).notes.filter((note) => note.includes(about));

it("still refuses a hostname of another Worker", async () => {
  api.answer(DOMAINS, [{ service: "shop", zone_id: "zone-1" }]);

  expect(await problems()).toEqual([expect.stringContaining("belongs to the Worker shop")]);
});

describe("the plan of the account", () => {
  it("passes with Workers Paid, also next to another plan", async () => {
    api.answer(PLANS, [plan("Business Plan"), plan("Workers Paid")]);

    expect([await problems(), await notes("Workers Paid")]).toEqual([[], []]);
  });

  it.each([
    ["nothing", []],
    ["only another plan", [plan("Business Plan")]],
    ["one that was cancelled", [plan("Workers Paid", "Cancelled")]],
    ["one that ran out", [plan("Workers Paid", "Expired")]],
  ])("is refused with %s", async (_name, plans) => {
    api.answer(PLANS, plans);

    expect(await problems()).toEqual([expect.stringContaining("has no Workers Paid plan")]);
  });

  it.each([
    ["the answer is no list", null],
    ["a contract can have another name for it", [plan("Enterprise", "Paid", true)]],
    ["there are more plans than one answer holds", Array(50).fill(plan("Business Plan"))],
  ])("is left to a person when %s", async (_name, plans) => {
    api.answer(PLANS, plans);

    expect([await problems(), await notes("Workers Paid")]).toEqual([
      [],
      [expect.stringContaining("Not checked: whether the account has the Workers Paid plan.")],
    ]);
  });

  it("is left to a person when the token may not read it", async () => {
    await api.stop();

    api = await startCloudflareApi();

    expect(await notes("Workers Paid")).toEqual([expect.stringContaining("Not checked:")]);
  });
});
