import { spawnSync } from "node:child_process";

import type { Answers, Host } from "./answers.ts";
import { isInGit } from "./folder.ts";

const HOSTS: Record<Host, string> = {
  planetscale: "a PlanetScale Postgres database",
  supabase: "a Supabase project",
  neon: "a Neon project",
  other: "a Postgres database",
  later: "a Postgres host",
};

const isInstalled = (command: string): boolean =>
  spawnSync(command, ["--version"], { stdio: "ignore" }).error === undefined;

// At most six lines.
export const nextSteps = (
  { database, host }: Answers,
  root: string,
  hasTool = isInstalled,
): ReadonlyArray<string> => {
  const postgres = database === "postgres";
  const mise = hasTool("mise");
  const vp = mise ? "vp" : "pnpm exec vp";

  return [
    mise
      ? "mise install"
      : "Optional: install mise (https://mise.jdx.dev) for vp and the pinned tools",
    ...(postgres && !hasTool("docker")
      ? ["Install Docker (https://docs.docker.com/get-started/get-docker/) for local Postgres"]
      : []),
    // The install adds the commit hook, which needs a repository.
    `${isInGit(root) ? "" : "git init && "}${mise ? "vp" : "pnpm"} install`,
    ...(postgres ? ["docker compose up -d --wait"] : []),
    `${vp} run check`,
    `To deploy, ${postgres ? `get ${HOSTS[host]} and ` : ""}follow docs/deploy.md`,
  ];
};
