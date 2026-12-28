import type { DeployTarget, Values } from "../deploy.ts";
import { valuesFrom } from "./cf.ts";
import type { Version } from "./deploy/cloud.ts";
import { answersAlone, liveIn, newestOf } from "./deploy/versions.ts";
import { ended, type Ended, type Io, refusal, runForPerson } from "./person.ts";
import { fullCommit, newerMigrations } from "./rollback-git.ts";
import { describeChoices, describePlan, describeRefusal, LEFT_TO_DO } from "./rollback-report.ts";
import { Stop } from "./stop.ts";

const OLD_SECRETS = "--old-secrets";

export interface Rollback {
  // The name of the Worker.
  readonly worker: string;
  // The names of the values that no text may show.
  readonly secrets: ReadonlyArray<string>;
  readonly versions: (values: Values) => Promise<ReadonlyArray<Version>>;
  readonly targetWith: (acceptsOldSecrets: boolean) => DeployTarget;
  // The folder of the app, in the Git repo of the project.
  readonly folder: string;
  // Whether this commit answers visitors in the end.
  readonly isAnswering: (commit: string) => boolean;
}

interface Asked {
  // Empty when the person named none.
  readonly commit: string;
  readonly acceptsOldSecrets: boolean;
}

const readVersions = ({ versions }: Rollback, values: Values): Promise<ReadonlyArray<Version>> =>
  versions(values).catch((error: Error) => {
    throw new Stop(
      `${error.message} Nothing changed. Check CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.`,
    );
  });

const liveIds = (versions: ReadonlyArray<Version>): ReadonlySet<string> =>
  new Set(liveIn(versions).map(({ id }) => id));

// What the person says yes to: who answers now, and who does after it.
const isSame = (
  before: ReadonlyArray<Version>,
  after: ReadonlyArray<Version>,
  commit: string,
): boolean =>
  liveIds(before).symmetricDifference(liveIds(after)).size === 0 &&
  newestOf(before, commit)?.id === newestOf(after, commit)?.id;

const done = (commit: string, changed: boolean): Ended => ({
  exitCode: 0,
  stdout: `${JSON.stringify({ commit, changed })}\n`,
});

// After the yes.
const putBack = async (
  { tell }: Io,
  on: Rollback,
  { commit, acceptsOldSecrets }: Asked,
  values: Values,
): Promise<Ended> => {
  const result = await on.targetWith(acceptsOldSecrets).rollBack(commit, values);

  if (result.kind !== "rolled-back") {
    tell(describeRefusal(result));

    return ended(1);
  }

  tell(`Cloudflare took the rollback to ${commit}.`);

  const isGood = on.isAnswering(commit);

  tell(LEFT_TO_DO);

  if (!isGood) {
    tell(
      "The check failed, so nothing proves which release answers visitors. Look at the app now.",
    );

    return ended(1);
  }

  return done(commit, true);
};

const act = async (io: Io, on: Rollback, asked: Asked): Promise<Ended> => {
  const values = valuesFrom(io.env, on.secrets);

  for (const name of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]) {
    if ((values[name] ?? "").trim() === "") {
      throw new Stop(`${name} has no value in your shell. Nothing changed.`);
    }
  }

  const versions = await readVersions(on, values);

  if (asked.commit === "") {
    io.tell(`Name the commit: vp run rollback <commit>\n${describeChoices(versions)}`);

    return ended(2);
  }

  const commit = fullCommit(on.folder, asked.commit);
  const goal = newestOf(versions, commit);

  if (goal === undefined) {
    io.tell(`Cloudflare has no version of commit ${commit}.\n${describeChoices(versions)}`);

    return ended(1);
  }

  if (answersAlone(versions, commit)) {
    io.tell(`Commit ${commit} already answers every visitor. Nothing changed.`);

    return done(commit, false);
  }

  const { acceptsOldSecrets } = asked;
  const newer = newerMigrations(on.folder, commit);

  io.tell(describePlan({ worker: on.worker, versions, goal, newer, acceptsOldSecrets }));

  const refused = await refusal(io, "Shall this go to production? Type yes: ");

  if (refused !== undefined) {
    return refused;
  }

  // The question can wait for long, and the pipeline can deploy meanwhile.
  if (!isSame(versions, await readVersions(on, values), commit)) {
    throw new Stop("The versions changed since you were asked. Nothing changed. Run it again.");
  }

  return putBack(io, on, { commit, acceptsOldSecrets }, values);
};

// Puts an older commit back in front of visitors. Only for a person.
export const runRollback = (io: Io, on: Rollback): Promise<Ended> => {
  const commit = io.args.find((arg) => !arg.startsWith("-")) ?? "";

  return runForPerson(
    { ...io, args: io.args.filter((arg) => arg !== commit && arg !== OLD_SECRETS) },
    {
      name: `vp run rollback <commit> [${OLD_SECRETS}]`,
      secrets: on.secrets,
      notInPipeline: "A pipeline cannot decide which release is the good one.",
    },
    (safe) => act(safe, on, { commit, acceptsOldSecrets: io.args.includes(OLD_SECRETS) }),
  );
};
