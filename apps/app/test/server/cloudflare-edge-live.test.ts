import { afterEach, expect, it } from "vite-plus/test";

import { edgeRules, liveZone } from "../../hosting/cloudflare/edge.ts";
import { edgeRoomContract } from "../contracts/cloudflare-edge-room.ts";
import { edgeZoneContract, type RigWith } from "../contracts/cloudflare-edge-zone.ts";
import { startZoneApi, type ZoneApi } from "../support/cloudflare-zone-api.ts";

const APP = { name: "harbor", domains: ["app.example.com"] };

const RULES = edgeRules(APP, { challengeCountries: [], challengeNetworks: [] });

const apis: ZoneApi[] = [];

afterEach(async () => {
  await Promise.all(apis.splice(0).map((api) => api.stop()));
});

const start = async (...from: Parameters<typeof startZoneApi>): Promise<ZoneApi> => {
  const api = await startZoneApi(...from);

  apis.push(api);

  return api;
};

const rigWith: RigWith = async (from) => {
  const api = await start(from);

  return { ...api, zoneOf: (app) => liveZone(app, api.env) };
};

edgeZoneContract("the API of Cloudflare", rigWith);

edgeRoomContract("the API of Cloudflare", rigWith);

const writesOf = (api: ZoneApi) => api.asked().filter((request) => !request.startsWith("GET"));

it("makes the list of a new zone with its first rule, and then adds one rule at a time", async () => {
  const api = await start({});

  await liveZone(APP, api.env).put(RULES);

  expect(writesOf(api)).toEqual([
    "POST /rulesets",
    "POST /rulesets/ruleset-1/rules",
    "POST /rulesets/ruleset-1/rules",
  ]);
  expect(api.sent()[0]).toMatchObject({
    kind: "zone",
    phase: "http_request_firewall_custom",
    rules: [{ ref: RULES[0]?.ref, action: "block", enabled: true, expression: RULES[0]?.when }],
  });
  expect(api.sent()[1]).toMatchObject({
    ref: RULES[1]?.ref,
    action: "managed_challenge",
  });
  expect(api.sent()[2]).toEqual({
    ref: RULES[2]?.ref,
    description: RULES[2]?.does,
    action: "skip",
    action_parameters: { products: ["bic"] },
    expression: RULES[2]?.when,
    enabled: true,
  });
});

it("never sends the whole list, and names one rule in each write", async () => {
  const api = await start({ theirs: ["mine"] });
  const zone = liveZone(APP, api.env);

  await zone.put(RULES);
  api.turnOff(RULES[0]?.ref ?? "");
  await zone.put(RULES);
  await zone.put([]);

  expect(writesOf(api)).toEqual([
    ...RULES.map(() => "POST /rulesets/ruleset-1/rules"),
    "PATCH /rulesets/ruleset-1/rules/rule-1",
    ...RULES.map((_, index) => `DELETE /rulesets/ruleset-1/rules/rule-${index + 1}`),
  ]);
});

it("puts its rules on again after the last one was removed", async () => {
  const api = await start({});
  const zone = liveZone(APP, api.env);

  await zone.put(RULES);
  await zone.put([]);

  expect(await zone.read()).toMatchObject({ kind: "read", ours: [] });
  expect(await zone.put(RULES)).toMatchObject({ kind: "put" });
});

it.each([
  ["no JSON", 200, "<html>", "unknown"],
  ["no list", 200, '{"success":true,"result":null}', "unknown"],
  [
    "a rule with no ID",
    200,
    '{"success":true,"result":{"id":"r","rules":[{"action":"block"}]}}',
    "unknown",
  ],
  ["an outage", 502, "", "unknown"],
  ["a bad request", 400, "", "unknown"],
  ["no right", 403, "", "denied"],
])(
  "writes nothing when only the list of rules answers with %s",
  async (_name, status, body, why) => {
    const api = await start({ theirs: ["mine"] });
    const zone = liveZone(APP, api.env);

    api.answerTo("rules", status, body);

    expect(await zone.read()).toMatchObject({ kind: "stopped", why: { kind: why } });
    expect(await zone.put(RULES)).toMatchObject({ kind: "stopped", why: { kind: why } });
    expect(writesOf(api)).toEqual([]);
  },
);

const FAILED = { success: false, errors: [{ code: 10_000, message: "internal" }] };

it.each([
  ["zone", { name: "example.com", status: "active" }],
  ["rules", { id: "ruleset-1" }],
  ["rules", { id: "ruleset-1", rules: [] }],
] as const)("writes nothing when the read of the %s says that it failed", async (what, result) => {
  const api = await start({ theirs: ["mine"] });
  const zone = liveZone(APP, api.env);

  api.answerTo(what, 200, JSON.stringify({ ...FAILED, result }));

  expect(await zone.read()).toMatchObject({ kind: "stopped", why: { kind: "unknown" } });
  expect(await zone.put(RULES)).toMatchObject({ kind: "stopped", why: { kind: "unknown" } });
  expect(writesOf(api)).toEqual([]);
});
