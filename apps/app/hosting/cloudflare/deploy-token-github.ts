import { ENVIRONMENT, type Repo, runGh } from "./github.ts";
import { Stop } from "./stop.ts";

// A secret of the whole repo would be open to a workflow on any branch, so nothing here falls back to one.
export const checkEnvironment = async ({ name, isPrivate }: Repo): Promise<void> => {
  const answer = await runGh([
    "api",
    "--hostname",
    "github.com",
    `repos/${name}/environments/${ENVIRONMENT}`,
  ]);

  if (answer.ok) {
    return;
  }

  if (!/HTTP 40[34]/u.test(answer.stderr)) {
    throw new Stop(
      `GitHub did not say whether ${name} has the environment ${ENVIRONMENT}. Try again in a few minutes.`,
    );
  }

  throw new Stop(
    `${name} has no environment ${ENVIRONMENT} that gh can see. ${
      isPrivate
        ? "On a private repo, GitHub Free has no environments, so that takes a paid plan. "
        : ""
    }Make it as step 5 of docs/deploy.md says.`,
  );
};

// The value goes in on stdin. Gives what `gh` said when it failed, which can hold anything, so the caller hides
// the secrets in it.
export const putInGitHub = async (
  kind: "secret" | "variable",
  name: string,
  value: string,
  repo: Repo,
): Promise<string | undefined> => {
  const answer = await runGh(
    // With the repo that the person said yes to.
    [kind, "set", name, "--env", ENVIRONMENT, "--repo", `github.com/${repo.name}`],
    value,
  );

  return answer.ok ? undefined : `gh could not set the ${kind} ${name}. ${answer.stderr.trim()}`;
};
