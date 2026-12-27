import { Schema } from "effect";

import type { Values } from "../deploy.ts";
import { canAsk } from "./cf.ts";
import type { Findings } from "./deploy/cloud.ts";

const decodeSubscriptions = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Array(
        Schema.Struct({
          state: Schema.optionalKey(Schema.String),
          rate_plan: Schema.Struct({
            id: Schema.String,
            is_contract: Schema.optionalKey(Schema.Boolean),
          }),
        }),
      ),
    }),
  ),
);

type Subscription = ReturnType<typeof decodeSubscriptions>["result"][number];

export const PLAN_NOT_CHECKED =
  "Not checked: whether the account has the Workers Paid plan. The limits in cloudflare.config.ts need it.";

const FREE =
  "The account has no Workers Paid plan, and the limits in cloudflare.config.ts need it. Cloudflare would refuse the upload, after the migrations ran. Turn the plan on in the Cloudflare dashboard. If it is on there, use an API token without Billing Read: then this is a note, and you decide.";

const UNKNOWN: Findings = { problems: [], notes: [PLAN_NOT_CHECKED] };

const isOver = ({ state }: Subscription): boolean => state === "Cancelled" || state === "Expired";

// WORKERS_PAID, or one that a partner sells, such as PARTNERS_WORKERS_SS:
// https://developers.cloudflare.com/tenant/reference/subscriptions/
const isWorkers = ({ rate_plan: { id } }: Subscription): boolean => /workers/iu.test(id);

const isRunning = ({ state }: Subscription): boolean =>
  state === "Paid" || state === "Provisioned" || state === "Trial";

// A contract can hold Workers without a line of its own.
const isContract = ({ rate_plan: plan }: Subscription): boolean =>
  plan.is_contract === true || /ent(?:erprise)?$/iu.test(plan.id);

const verdictOn = (subscriptions: ReadonlyArray<Subscription>): Findings => {
  const current = subscriptions.filter((subscription) => !isOver(subscription));

  if (current.some((subscription) => isWorkers(subscription) && isRunning(subscription))) {
    return { problems: [], notes: [] };
  }

  return current.some((subscription) => isWorkers(subscription) || isContract(subscription))
    ? UNKNOWN
    : { problems: [FREE], notes: [] };
};

// The token of the pipeline cannot see the plan, and must not get the right to. A person's may.
export const checkPlan = async (values: Values): Promise<Findings> => {
  if (!canAsk(values)) {
    return UNKNOWN;
  }

  const base = values["CLOUDFLARE_API_BASE_URL"] ?? "https://api.cloudflare.com/client/v4";

  try {
    const response = await fetch(
      `${base}/accounts/${values["CLOUDFLARE_ACCOUNT_ID"] ?? ""}/subscriptions`,
      {
        headers: { authorization: `Bearer ${values["CLOUDFLARE_API_TOKEN"] ?? ""}` },
        signal: AbortSignal.timeout(10_000),
      },
    );

    return response.ok ? verdictOn(decodeSubscriptions(await response.text()).result) : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
};
