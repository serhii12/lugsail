import type { DeployTarget } from "../../deploy.ts";
import { type App, attemptFor, readLive } from "./attempt.ts";
import type { Cloud, PutLive } from "./cloud.ts";
import { answersAlone, liveIn, newestOf } from "./versions.ts";

// Cloudflare's own sentence when it has another shape than the one we know.
const whatChanged = (says: string): string => {
  const names = /The following secrets have changed: ([\w$-]+(?:, [\w$-]+)*)\.?\s*$/u.exec(
    says,
  )?.[1];

  return names === undefined
    ? `Cloudflare refused, because a secret changed since that version: ${says}`
    : `These secrets changed since that version: ${names}.`;
};

const secretsChanged = (says: string, commit: string): string =>
  `${whatChanged(says)} The old version runs with the old values. If they still work, run: vp run rollback ${commit} --old-secrets`;

// The bypass can skip other checks of Cloudflare too, so it never goes with the first try.
const putBack = async (
  put: (checks: "checked" | "bypassed") => Promise<PutLive>,
  acceptsOldSecrets: boolean,
  commit: string,
): Promise<void> => {
  const first = await put("checked");

  const last =
    first.kind === "secrets-changed" && acceptsOldSecrets ? await put("bypassed") : first;

  if (last.kind === "secrets-changed") {
    throw new Error(secretsChanged(last.says, commit));
  }
};

export const rollBackOn = (cloud: Cloud, app: App): DeployTarget["rollBack"] => {
  const attempt = attemptFor(app);

  return async (commit, values) => {
    const listed = await attempt(cloud.versions(values), values);

    if (!listed.ok) {
      return { kind: "failed", reason: listed.reason };
    }

    const goal = newestOf(listed.answer, commit);

    if (goal === undefined) {
      return { kind: "no-such-release" };
    }

    if (answersAlone(listed.answer, commit)) {
      return { kind: "rolled-back", commit };
    }

    const put = await attempt(
      putBack(
        (checks) => cloud.putLive(goal.id, checks, values),
        app.acceptsOldSecrets === true,
        commit,
      ),
      values,
    );

    if (put.ok) {
      return { kind: "rolled-back", commit };
    }

    // The answer can be lost after Cloudflare did it.
    const before = new Set(liveIn(listed.answer).map(({ id }) => id));
    const after = await readLive(cloud, values);

    if (after?.symmetricDifference(new Set([goal.id])).size === 0) {
      return { kind: "rolled-back", commit };
    }

    return {
      kind: "failed",
      reason:
        after?.symmetricDifference(before).size === 0
          ? put.reason
          : `${put.reason} Nothing proves which release answers visitors now.`,
    };
  };
};
