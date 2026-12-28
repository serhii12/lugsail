import type { RolledBack } from "../deploy.ts";
import type { Version } from "./deploy/cloud.ts";
import { liveIn } from "./deploy/versions.ts";

type Versions = ReadonlyArray<Version>;

const nameOf = ({ id, commit }: Version): string =>
  commit === undefined ? `no commit tag (version ${id})` : `commit ${commit} (version ${id})`;

// The commits that Cloudflare still has a version of, the newest first.
export const describeChoices = (versions: Versions): string => {
  const live = new Set(liveIn(versions).map(({ commit }) => commit));
  const commits = [...new Set(versions.flatMap(({ commit }) => commit ?? []))];

  return commits.length === 0
    ? "Cloudflare has no version with a commit, so there is nothing to roll back to."
    : [
        "You can roll back to these commits, the newest first:",
        ...commits.map((commit) => `- ${commit}${live.has(commit) ? " (live now)" : ""}`),
      ].join("\n");
};

const describeMigrations = (newer: ReadonlyArray<string> | undefined): ReadonlyArray<string> => {
  if (newer === undefined) {
    return ["Git cannot tell which migrations are newer than that commit."];
  }

  return newer.length === 0
    ? []
    : [
        "The old code then runs on a newer schema. That commit does not have these migrations:",
        ...newer.map((path) => `- ${path}`),
      ];
};

interface Plan {
  readonly worker: string;
  readonly versions: Versions;
  readonly goal: Version;
  // Undefined when Git cannot tell.
  readonly newer: ReadonlyArray<string> | undefined;
  readonly acceptsOldSecrets: boolean;
}

export const describePlan = ({
  worker,
  versions,
  goal,
  newer,
  acceptsOldSecrets,
}: Plan): string => {
  const live = liveIn(versions);

  return [
    `Rollback of the Worker ${worker}:`,
    ...(live.length === 0 ? ["- Live now: nothing"] : []),
    ...live.map(
      (version) =>
        `- Live now${live.length > 1 ? ", for a part of the visitors" : ""}: ${nameOf(version)}`,
    ),
    `- Live after it, for every visitor: ${nameOf(goal)}`,
    "It does not undo migrations, data, the domain or the settings of a provider.",
    ...describeMigrations(newer),
    ...(acceptsOldSecrets
      ? ["If a secret changed since that version, its old value comes back too."]
      : []),
  ].join("\n");
};

export const describeRefusal = (result: Exclude<RolledBack, { kind: "rolled-back" }>): string => {
  if (result.kind === "no-such-release") {
    return "Cloudflare no longer has a version of that commit. Nothing changed.";
  }

  return result.kind === "schema-is-newer"
    ? `The database has the newer migration ${result.newest}. Nothing changed.`
    : `The rollback failed. ${result.reason}`;
};

export const LEFT_TO_DO =
  "Now revert the bad commit on main. If you do not, the next push deploys it again.";
