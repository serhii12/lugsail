import { Schema } from "effect";

import { askCloudflare, CloudflareFailure } from "./deploy-api.ts";

const Subscription = Schema.Struct({
  state: Schema.optional(Schema.String),
  rate_plan: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        id: Schema.optional(Schema.NullOr(Schema.String)),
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

const nameOf = (plan: Plan): string =>
  (plan?.public_name ?? "").trim().replaceAll(/\s+/gu, " ").toLowerCase();

// The IDs are in Cloudflare's list of subscriptions for tenants. It gives no names, and says that it is
// not complete.
const isPaid = (plan: Plan): boolean =>
  plan?.id === "WORKERS_PAID" || nameOf(plan) === "workers paid";

const isFree = (plan: Plan): boolean =>
  plan?.id === "WORKERS_FREE" || /^workers\b.*\bfree\b/u.test(nameOf(plan));

// A name that only holds the word, such as Analytics for Workers, is another product.
const isUnknownWorkers = (plan: Plan): boolean =>
  !isFree(plan) &&
  (/^(?:PARTNERS_)?WORKERS_/u.test(plan?.id ?? "") || /^workers\b/u.test(nameOf(plan)));

// Workers Paid can hide behind a plan with no name, and behind a contract, which has a name of its own.
const isUnclear = (plan: Plan): boolean =>
  (nameOf(plan) === "" && !isFree(plan)) || plan?.is_contract === true;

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

    if (plans.some(isPaid)) {
      return { plan: "paid" };
    }

    if (plans.some(isUnknownWorkers)) {
      return notChecked("It has a Workers plan with a name that this check does not know.");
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
