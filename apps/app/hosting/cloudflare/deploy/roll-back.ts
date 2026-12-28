import type { DeployTarget, RolledBack, Values } from "../../deploy.ts";
import { hidden } from "../hide.ts";
import { attemptFor, readLive } from "./attempt.ts";
import type { PutLive, Version, CloudVersions } from "./cloud.ts";
import { answersAlone, liveIds, newestOf } from "./versions.ts";

// What a person said yes to.
interface Agreed {
  // The ID of the version that goes out.
  readonly goal: string;
  // The IDs of the versions that answered visitors.
  readonly live: ReadonlySet<string>;
  // Whether the old values may come back of secrets that changed since then.
  readonly acceptsOldSecrets: boolean;
}

const isAsAgreed = (
  versions: ReadonlyArray<Version>,
  goal: Version | undefined,
  agreed: Agreed,
): boolean =>
  goal?.id === agreed.goal && liveIds(versions).symmetricDifference(agreed.live).size === 0;

// Cloudflare's own sentence when it has another shape than the one we know.
const whatChanged = (says: string): string => {
  const names = /The following secrets have changed: ([\w$-]+(?:, [\w$-]+)*)\.?\s*$/u.exec(
    says,
  )?.[1];

  return names === undefined
    ? `Cloudflare refused, because a secret changed since that version: ${says}`
    : `These secrets changed since that version: ${names}.`;
};

const describe = (
  { kind, says }: Exclude<PutLive, { kind: "live" }>,
  commit: string,
  acceptsOldSecrets: boolean,
): string => {
  if (kind === "refused") {
    return says;
  }

  return acceptsOldSecrets
    ? `Cloudflare still refused, though you accept the old values of the secrets: ${says}`
    : `${whatChanged(says)} The old version runs with the old values. If they still work, run: vp run rollback ${commit} --old-secrets`;
};

// The bypass can skip other checks of Cloudflare too, so it never goes with the first try.
const putBack = async (
  cloud: CloudVersions,
  id: string,
  acceptsOldSecrets: boolean,
  values: Values,
): Promise<PutLive> => {
  const first = await cloud.putLive(id, "checked", values);

  return first.kind === "secrets-changed" && acceptsOldSecrets
    ? cloud.putLive(id, "bypassed", values)
    : first;
};

interface Seen {
  readonly goal: ReadonlySet<string>;
  readonly before: ReadonlySet<string>;
  // Undefined when nobody can tell.
  readonly after: ReadonlySet<string> | undefined;
}

// Cloudflare can have done it all the same, so who answers now decides.
const withNoAnswer = (
  commit: string,
  reason: string,
  { goal, before, after }: Seen,
): RolledBack => {
  if (after?.symmetricDifference(goal).size === 0) {
    return { kind: "rolled-back", commit };
  }

  return {
    kind: "failed",
    reason:
      after?.symmetricDifference(before).size === 0
        ? reason
        : `${reason} Nothing proves which release answers visitors now.`,
  };
};

// With `agreed`, it writes only what a person said yes to. The list that it compares with that is the one
// that it picks from.
export const rollBackOn = (
  cloud: CloudVersions,
  secrets: ReadonlyArray<string>,
  agreed?: Agreed,
): DeployTarget["rollBack"] => {
  const attempt = attemptFor(secrets);
  const acceptsOldSecrets = agreed?.acceptsOldSecrets ?? false;

  return async (commit, values) => {
    const listed = await attempt(cloud.versions(values), values);

    if (!listed.ok) {
      return { kind: "failed", reason: `${listed.reason} Nothing changed.` };
    }

    const goal = newestOf(listed.answer, commit);

    if (agreed !== undefined && !isAsAgreed(listed.answer, goal, agreed)) {
      return {
        kind: "failed",
        reason: "The versions changed since you were asked. Nothing changed. Run it again.",
      };
    }

    if (goal === undefined) {
      return { kind: "no-such-release" };
    }

    if (answersAlone(listed.answer, commit)) {
      return { kind: "rolled-back", commit };
    }

    const put = await attempt(putBack(cloud, goal.id, acceptsOldSecrets, values), values);

    if (put.ok) {
      return put.answer.kind === "live"
        ? { kind: "rolled-back", commit }
        : {
            kind: "failed",
            reason: hidden(describe(put.answer, commit, acceptsOldSecrets), secrets, values),
          };
    }

    return withNoAnswer(commit, put.reason, {
      goal: new Set([goal.id]),
      before: liveIds(listed.answer),
      after: await readLive(cloud, values),
    });
  };
};
