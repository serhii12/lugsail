import type { Values } from "../../deploy.ts";
import { hidden } from "../hide.ts";
import type { CloudVersions } from "./cloud.ts";
import { liveIds } from "./versions.ts";

// What a release and a rollback share.

type Tried<Answer> =
  | { readonly ok: true; readonly answer: Answer }
  | { readonly ok: false; readonly reason: string };

// Runs one call to the account. What went wrong comes back with none of these secrets in it.
export const attemptFor =
  (secrets: ReadonlyArray<string>) =>
  async <Answer>(step: Promise<Answer>, values: Values): Promise<Tried<Answer>> => {
    try {
      return { ok: true, answer: await step };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Unknown error.";

      return { ok: false, reason: hidden(reason, secrets, values) };
    }
  };

// The IDs of the versions that answer visitors, or undefined when nobody can tell.
export const readLive = async (
  cloud: CloudVersions,
  values: Values,
): Promise<ReadonlySet<string> | undefined> => {
  try {
    return liveIds(await cloud.versions(values));
  } catch {
    return undefined;
  }
};
