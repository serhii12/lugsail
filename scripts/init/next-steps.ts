import { spawnSync } from "node:child_process";

import type { Answers, Host } from "./answers.ts";

export interface Machine {
  readonly mise: boolean;
  readonly docker: boolean;
  readonly git: boolean;
}

const isInstalled = (command: string): boolean =>
  spawnSync(command, ["--version"], { stdio: "ignore" }).error === undefined;

export const thisMachine = (git: boolean): Machine => ({
  mise: isInstalled("mise"),
  docker: isInstalled("docker"),
  git,
});

const HOSTS: Record<Host, string> = {
  planetscale: "a PlanetScale Postgres database",
  supabase: "a Supabase project",
  neon: "a Neon project",
  other: "a Postgres database",
  later: "a Postgres host",
};

// At most six lines.
export const nextSteps = (
  { database, host }: Answers,
  { mise, docker, git }: Machine,
): ReadonlyArray<string> => {
  const vp = mise ? "vp" : "pnpm exec vp";
  // The install adds the commit hook, which needs a repository.
  const install = `${git ? "" : "git init && "}${mise ? "vp" : "pnpm"} install`;

  const missing = [
    mise
      ? "mise install"
      : "Optional: install mise (https://mise.jdx.dev) for vp and the pinned tools",
    ...(docker || database === "d1"
      ? []
      : ["Install Docker (https://docs.docker.com/get-started/get-docker/) for local Postgres"]),
  ];

  // The formatter comes after the install, because a new name changes where lines break.
  return database === "d1"
    ? [
        ...missing,
        `${install} && ${vp} run format`,
        `${vp} run check`,
        "To deploy, follow docs/deploy.md",
      ]
    : [
        ...missing,
        `${install} && ${vp} run format`,
        "docker compose up -d --wait",
        `${vp} run check`,
        `To deploy, get ${HOSTS[host]} and follow docs/deploy.md`,
      ];
};
