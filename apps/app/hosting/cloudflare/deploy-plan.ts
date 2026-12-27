import { Schema } from "effect";

import { askCloudflare, CloudflareFailure } from "./deploy-api.ts";

const Subscription = Schema.Struct({
  state: Schema.optional(Schema.String),
  rate_plan: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        public_name: Schema.optional(Schema.NullOr(Schema.String)),
        is_contract: Schema.optional(Schema.NullOr(Schema.Boolean)),
      }),
    ),
  ),
});

const decodePlans = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ result: Schema.Array(Subscription) })),
);

// The most that one answer holds.
const MOST = 50;

const OVER: ReadonlySet<string | undefined> = new Set(["Cancelled", "Expired", "Failed"]);

export type PlanAnswer =
  | { readonly plan: "paid" }
  | { readonly plan: "free" }
  | {
      readonly plan: "not-checked";
      // A sentence for a person.
      readonly reason: string;
      // True when Cloudflare is down or busy: nobody has to change a thing, only wait.
      readonly tryAgain: boolean;
    };

type Plan = (typeof Subscription.Type)["rate_plan"];

// Workers Paid can hide behind a plan with no name, and behind a contract, which has a name of its own.
const isUnclear = (plan: Plan): boolean =>
  (plan?.public_name ?? "").trim() === "" || plan?.is_contract === true;

const notChecked = (reason: string, tryAgain = false): PlanAnswer => ({
  plan: "not-checked",
  reason,
  tryAgain,
});

// Whether the account has Workers Paid. Never throws.
export const readPlan = async (env: NodeJS.ProcessEnv): Promise<PlanAnswer> => {
  const account = env["CLOUDFLARE_ACCOUNT_ID"] ?? "";

  try {
    const answer = await askCloudflare(`/accounts/${account}/subscriptions?per_page=${MOST}`, env);
    const { result } = decodePlans(answer);
    const plans = result.filter(({ state }) => !OVER.has(state)).map((plan) => plan.rate_plan);

    if (plans.some((plan) => plan?.public_name === "Workers Paid")) {
      return { plan: "paid" };
    }

    return result.length >= MOST || plans.some(isUnclear)
      ? notChecked("The list of its plans does not say it clearly.")
      : { plan: "free" };
  } catch (error) {
    if (!(error instanceof CloudflareFailure)) {
      return notChecked("The answer of Cloudflare is not a list of plans.");
    }

    return error.kind === "denied"
      ? notChecked("The API token cannot read the plans, which takes Billing Read.")
      : notChecked(error.message, error.kind === "outage");
  }
};
