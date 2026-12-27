import type { Verdict } from "./deploy-api.ts";
import { checkHostname } from "./deploy-hostname.ts";
import { checkHttps } from "./deploy-https.ts";
import { checkPlan } from "./deploy-plan.ts";

interface Target {
  readonly name: string;
  readonly domains: ReadonlyArray<string>;
}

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
