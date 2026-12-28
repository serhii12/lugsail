import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { checkAccount } from "../../hosting/cloudflare/deploy-account.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";

// A .invalid name never resolves, so no DNS record stands in the way.
const WORKER = { name: "harbor", domains: ["app.harbor.invalid"] };

const DOMAINS = "/workers/domains?hostname=app.harbor.invalid";
const PLANS = "/subscriptions?per_page=50";

const HTTPS = "/zones/zone-1/settings/always_use_https";

const plan = (name: string, state = "Paid", isContract = false) => ({
  state,
  rate_plan: { public_name: name, is_contract: isContract },
});

let api: CloudflareApi;

beforeEach(async () => {
  api = await startCloudflareApi();
  api.answer(DOMAINS, []);
  api.answer(PLANS, [plan("Workers Paid")]);
  api.answer("/zones?name=harbor.invalid", [{ id: "zone-1" }]);
  api.answer("/zones?name=app.harbor.invalid", []);
  api.answer(HTTPS, { id: "always_use_https", value: "on" });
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
  it("is no topic for a Worker with no limits, which the Free plan takes", async () => {
    api.answer(PLANS, []);

    expect(await checkAccount({ ...WORKER, needsPaidPlan: false }, api.env)).toEqual({
      problems: [],
      notes: [],
    });
  });

  it("passes with Workers Paid, also next to a plan that nobody can read", async () => {
    api.answer(PLANS, [
      plan("Business Plan"),
      { state: "Paid", rate_plan: { public_name: null, is_contract: null } },
      plan("Workers Paid"),
    ]);

    expect([await problems(), await notes("Workers Paid")]).toEqual([[], []]);
  });

  // Cloudflare lists the ID WORKERS_PAID for it.
  it.each([
    ["its ID", { id: "WORKERS_PAID", public_name: "Developer Platform" }],
    ["its ID alone", { id: "WORKERS_PAID" }],
    ["its name in other letters and spaces", { public_name: " workers  PAID " }],
  ])("passes with Workers Paid under %s", async (_name, ratePlan) => {
    api.answer(PLANS, [{ state: "Paid", rate_plan: ratePlan }]);

    expect([await problems(), await notes("Workers Paid")]).toEqual([[], []]);
  });

  it.each([
    ["ID", { id: "WORKERS_NEXT", public_name: "Next" }],
    ["ID of a partner", { id: "PARTNERS_WORKERS_ENT" }],
    ["name", { public_name: "Workers Unlimited" }],
  ])("is left to a person with a Workers plan of an unknown %s", async (_name, ratePlan) => {
    // Also next to a Free one.
    api.answer(PLANS, [plan("Workers Free"), { state: "Paid", rate_plan: ratePlan }]);

    expect([await problems(), await notes("Workers Paid")]).toEqual([
      [],
      [expect.stringMatching(/^Not checked: .*a name that this check does not know/u)],
    ]);
  });

  it.each([
    ["nothing", []],
    ["the Free plan of Workers", [plan("Workers Free")]],
    ["another name of it", [plan("Workers Free Plan")]],
    ["only the ID of it", [{ state: "Paid", rate_plan: { id: "WORKERS_FREE" } }]],
    ["another free product of Workers", [plan("Workers KV Free")]],
    ["it next to a product for Workers", [plan("Workers Free"), plan("Analytics for Workers")]],
    ["a name that nobody at Cloudflare gives", [plan("Cloudflare Workers Paid")]],
    ["an unknown Workers plan that ran out", [plan("Workers Unlimited", "Expired")]],
    ["only another plan", [plan("Business Plan")]],
    ["one that was cancelled", [plan("Workers Paid", "Cancelled")]],
    ["one that ran out", [plan("Workers Paid", "Expired")]],
    ["one with no name that ran out", [{ state: "Expired" }]],
  ])("is refused with %s", async (_name, plans) => {
    api.answer(PLANS, plans);

    expect(await problems()).toEqual([expect.stringContaining("has no Workers Paid plan")]);
  });

  it.each([
    ["the answer is no list", null],
    ["a contract can have another name for it", [plan("Enterprise", "Paid", true)]],
    ["a plan has only an ID", [{ state: "Paid", rate_plan: { id: "unrecognized" } }]],
    ["the name of a plan is empty", [plan("Business Plan"), plan(" ")]],
    ["the name of a plan is null", [{ state: "Paid", rate_plan: { public_name: null } }]],
    ["a subscription names no plan", [{ state: "Paid" }]],
    ["there are more plans than one answer holds", Array(50).fill(plan("Business Plan"))],
  ])("is left to a person when %s", async (_name, plans) => {
    api.answer(PLANS, plans);

    expect([await problems(), await notes("Workers Paid")]).toEqual([
      [],
      [expect.stringContaining("Not checked: whether the account has the Workers Paid plan.")],
    ]);
  });

  it.each([401, 403])("is left to a person when the token may not read it: %i", async (status) => {
    api.fail(PLANS, status);

    expect([await problems(), await notes("Workers Paid")]).toEqual([
      [],
      [expect.stringMatching(/^Not checked: .*Billing Read/u)],
    ]);
  });

  // The migrations come next, and a Free account must not get that far.
  it.each([429, 500, 503])("stops the deploy while Cloudflare answers %i", async (status) => {
    api.fail(PLANS, status);

    const { problems: found, notes: said } = await checkAccount(WORKER, api.env);

    expect(found).toEqual([
      expect.stringMatching(new RegExp(`Workers Paid plan.*HTTP ${status}.*Try again`, "u")),
    ]);
    expect(`${found.join()}${said.join()}`).not.toContain("Billing Read");
  });

  it("stops the deploy when Cloudflare gives no answer", async () => {
    await api.stop();

    expect(await problems()).toEqual([
      expect.stringMatching(/Workers Paid plan.*no answer.*Try again/u),
      expect.stringMatching(/app\.harbor\.invalid is in use.*no answer.*Try again/u),
    ]);
  });
});

describe("plain http", () => {
  it("is no news when the zone sends it to https", async () => {
    expect(await checkAccount(WORKER, api.env)).toEqual({ problems: [], notes: [] });
  });

  // A redirect rule can do the same, and this setting does not show it. So it is no reason to stop.
  it("is told to a person, and stops nothing, when the zone does not", async () => {
    api.answer(HTTPS, { id: "always_use_https", value: "off" });

    expect(await checkAccount(WORKER, api.env)).toEqual({
      problems: [],
      notes: [
        expect.stringMatching(/^Warning: "Always Use HTTPS" is off .* app\.harbor\.invalid/u),
      ],
    });
  });

  it("takes the zone from the domain of the Worker, when a deploy made it already", async () => {
    api.answer(DOMAINS, [{ service: "harbor", zone_id: "zone-2" }]);
    api.answer("/zones/zone-2/settings/always_use_https", { value: "off" });

    expect(await notes("Always Use HTTPS")).toHaveLength(1);
  });

  it.each([
    ["the zone is not in its list", "/zones?name=harbor.invalid", []],
    ["the setting has no answer", HTTPS, null],
  ])("is left to a person when %s", async (_name, path, answer) => {
    api.answer(path, answer);

    expect([await problems(), await notes("https")]).toEqual([
      [],
      [expect.stringContaining("Not checked: whether http://app.harbor.invalid goes to https.")],
    ]);
  });

  it("names the outage and not the token when Cloudflare is down, and stops nothing", async () => {
    api.fail(HTTPS, 503);

    const { problems: found, notes: said } = await checkAccount(WORKER, api.env);

    expect(found).toEqual([]);
    expect(said).toEqual([expect.stringMatching(/^Not checked: .*goes to https.*HTTP 503/u)]);
    expect(said.join()).not.toContain("token");
  });
});
