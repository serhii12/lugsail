import { isDeepStrictEqual } from "node:util";

import { Option, Schema } from "effect";

import type { Values } from "../../../deploy.ts";
import { askCloudflare, CloudflareFailure } from "../../deploy-api.ts";
import type { EdgeApp, EdgeRule, EdgeZone } from "../../edge.ts";
import type { Held, HeldRule, Phase } from "./phase.ts";
import { zoneOn } from "./zone.ts";

const PHASE = "http_request_firewall_custom";

// Of the Free plan: https://developers.cloudflare.com/waf/custom-rules/
const FREE_ROOM = 5;

const ACTIONS = {
  block: { action: "block" },
  challenge: { action: "managed_challenge" },
  "skip-browser-check": { action: "skip", action_parameters: { products: ["bic"] } },
} as const;

const KINDS = ["block", "challenge", "skip-browser-check"] as const;

const decodeZone = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      success: Schema.Literal(true),
      result: Schema.Struct({
        name: Schema.String,
        status: Schema.String,
        plan: Schema.optionalKey(Schema.Struct({ legacy_id: Schema.optionalKey(Schema.String) })),
      }),
    }),
  ),
);

const Rule = Schema.Struct({
  id: Schema.String,
  ref: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  action: Schema.String,
  action_parameters: Schema.optionalKey(Schema.Json),
  expression: Schema.String,
  enabled: Schema.optionalKey(Schema.Boolean),
});

const decodeRuleset = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      success: Schema.Literal(true),
      result: Schema.Struct({
        id: Schema.String,
        // Not there when the last rule is gone.
        rules: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, Schema.Json))),
      }),
    }),
  ),
);

const decodeRule = Schema.decodeUnknownOption(Rule);

const orFail = <Answer>(decoded: Option.Option<Answer>): Answer =>
  Option.getOrThrowWith(
    decoded,
    () => new CloudflareFailure("The answer of Cloudflare could not be read.", "other"),
  );

const ruleIn = (raw: typeof Rule.Type): EdgeRule | undefined => {
  const { ref = "", description = "", action, action_parameters: parameters = {} } = raw;

  const kind = KINDS.find((each) => {
    const ours = { action_parameters: {}, ...ACTIONS[each] };

    return isDeepStrictEqual(ours, { action_parameters: parameters, action });
  });

  return kind === undefined || raw.enabled === false
    ? undefined
    : { kind, ref, does: description, when: raw.expression };
};

const heldIn = (whole: Readonly<Record<string, Schema.Json>>): HeldRule => {
  const raw = orFail(decodeRule(whole));
  // A write can change these two on a rule that it does not touch.
  const { version: _version, last_updated: _updated, ...rest } = whole;

  return { id: raw.id, ref: raw.ref, rule: ruleIn(raw), whole: rest };
};

// A change needs every field, also the ones that stay as they are.
const bodyOf = ({ kind, ref, does, when }: EdgeRule) => ({
  ref,
  description: does,
  expression: when,
  enabled: true,
  ...ACTIONS[kind],
});

// Undefined when Cloudflare says that it is not there.
const orMissing = async (answer: Promise<string>): Promise<string | undefined> => {
  try {
    return await answer;
  } catch (error) {
    if (error instanceof CloudflareFailure && error.status === 404) {
      return undefined;
    }

    throw error;
  }
};

const livePhase = (values: Values): Phase => {
  const path = `/zones/${encodeURIComponent(values["CLOUDFLARE_ZONE_ID"] ?? "")}`;
  const env = { ...values, CLOUDFLARE_API_TOKEN: values["CLOUDFLARE_EDGE_TOKEN"] };

  const send = async (at: string, write: Parameters<typeof askCloudflare>[2]): Promise<void> => {
    await askCloudflare(`${path}/rulesets${at}`, env, write);
  };

  return {
    zone: async () => {
      const answer = await orMissing(askCloudflare(path, env));

      if (answer === undefined) {
        return undefined;
      }

      const { name, status, plan } = orFail(decodeZone(answer)).result;

      return {
        name,
        active: status === "active",
        room: plan?.legacy_id === "free" ? FREE_ROOM : undefined,
      };
    },

    // The zone itself was read before, so "not found" means that it never had a rule.
    read: async (): Promise<Held> => {
      const answer = await orMissing(
        askCloudflare(`${path}/rulesets/phases/${PHASE}/entrypoint`, env),
      );

      if (answer === undefined) {
        return { ruleset: undefined, rules: [] };
      }

      const { id, rules = [] } = orFail(decodeRuleset(answer)).result;

      return { ruleset: id, rules: rules.map(heldIn) };
    },

    add: ({ ruleset }, rule) =>
      ruleset === undefined
        ? send("", {
            method: "POST",
            body: { name: "default", kind: "zone", phase: PHASE, rules: [bodyOf(rule)] },
          })
        : send(`/${ruleset}/rules`, { method: "POST", body: bodyOf(rule) }),

    change: ({ ruleset }, id, rule) =>
      send(`/${ruleset}/rules/${id}`, { method: "PATCH", body: bodyOf(rule) }),

    remove: ({ ruleset }, id) => send(`/${ruleset}/rules/${id}`, { method: "DELETE" }),
  };
};

// The zone of CLOUDFLARE_ZONE_ID, with the token of a person in CLOUDFLARE_EDGE_TOKEN.
export const liveZone = (app: EdgeApp, values: Values): EdgeZone => zoneOn(livePhase(values), app);
