import { PASS, refuse, tell, type Verdict } from "./deploy-api.ts";
import { checkHostname } from "./deploy-hostname.ts";
import { checkHttps } from "./deploy-https.ts";
import { readPlan } from "./deploy-plan.ts";

interface Target {
  readonly name: string;
  readonly domains: ReadonlyArray<string>;
}

// Cloudflare takes no CPU limit on the Free plan, and says so only when it gets the Worker. By then the
// migrations ran.
const checkPlan = async (env: NodeJS.ProcessEnv): Promise<Verdict> => {
  const answer = await readPlan(env);

  if (answer.plan === "paid") {
    return PASS;
  }

  if (answer.plan === "free") {
    return refuse(
      "The Cloudflare account has no Workers Paid plan. This Worker has a CPU limit, which the Free plan refuses. Change the plan in the dashboard.",
    );
  }

  return answer.tryAgain
    ? refuse(
        `Nobody could check whether the account has the Workers Paid plan. ${answer.reason} Try again in a few minutes.`,
      )
    : tell(
        `Not checked: whether the account has the Workers Paid plan. ${answer.reason} Look in the dashboard. Without that plan, Cloudflare refuses this Worker after the migrations ran.`,
      );
};

// What only the real account knows: whether it can take this Worker, at these hostnames.
export const checkAccount = async (
  { name, domains }: Target,
  env: NodeJS.ProcessEnv,
): Promise<Verdict> => {
  const verdicts = await Promise.all([
    checkPlan(env),
    ...domains.map((domain) => checkHostname(domain, name, env)),
    ...domains.map((domain) => checkHttps(domain, env)),
  ]);

  return {
    problems: verdicts.flatMap(({ problems }) => problems),
    notes: verdicts.flatMap(({ notes }) => notes),
  };
};
