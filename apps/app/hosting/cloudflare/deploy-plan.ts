import { Schema } from "effect";

import { askCloudflare, PASS, refuse, tell, type Verdict } from "./deploy-api.ts";

const Subscription = Schema.Struct({
  state: Schema.optional(Schema.String),
  rate_plan: Schema.optional(
    Schema.Struct({
      public_name: Schema.optional(Schema.String),
      is_contract: Schema.optional(Schema.Boolean),
    }),
  ),
});

const decodePlans = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ result: Schema.Array(Subscription) })),
);

// The most that one answer holds.
const MOST = 50;

const OVER: ReadonlySet<string | undefined> = new Set(["Cancelled", "Expired", "Failed"]);

const leaveToPerson = (why: string): Verdict =>
  tell(
    `Not checked: whether the account has the Workers Paid plan. ${why} Without it, Cloudflare refuses this Worker after the migrations ran.`,
  );

// Cloudflare takes no CPU limit on the Free plan, and says so only when it gets the Worker.
export const checkPlan = async (env: NodeJS.ProcessEnv): Promise<Verdict> => {
  const account = env["CLOUDFLARE_ACCOUNT_ID"] ?? "";

  try {
    const answer = await askCloudflare(`/accounts/${account}/subscriptions?per_page=${MOST}`, env);
    const { result } = decodePlans(answer);
    const plans = result.filter(({ state }) => !OVER.has(state)).map((plan) => plan.rate_plan);

    if (plans.some((plan) => plan?.public_name === "Workers Paid")) {
      return PASS;
    }

    if (result.length >= MOST || plans.some((plan) => plan?.is_contract === true)) {
      return leaveToPerson("The list of its plans does not say.");
    }

    return refuse(
      "The Cloudflare account has no Workers Paid plan. This Worker has a CPU limit, which the Free plan refuses. Change the plan in the dashboard.",
    );
  } catch {
    return leaveToPerson("The API token cannot read the plans, which takes Billing Read.");
  }
};
