import type { Values } from "../../deploy.ts";
import { hidden } from "../hide.ts";
import type { Cloud } from "./cloud.ts";
import { liveIn } from "./versions.ts";

// What a release and a rollback share.

export interface App {
  // Of the Worker, and of what it needs.
  readonly name: string;
  // What is wrong before anybody asks Cloudflare.
  readonly problems: (values: Values) => ReadonlyArray<string>;
  // The names of the values that no text may show.
  readonly secrets: ReadonlyArray<string>;
  // Whether a person agreed that a rollback brings back the old values of secrets that changed since then.
  readonly acceptsOldSecrets?: boolean;
}

type Tried<Answer> =
  | { readonly ok: true; readonly answer: Answer }
  | { readonly ok: false; readonly reason: string };

// Runs one call to the account. What went wrong comes back with no secret in it.
export const attemptFor =
  (app: App) =>
  async <Answer>(step: Promise<Answer>, values: Values): Promise<Tried<Answer>> => {
    try {
      return { ok: true, answer: await step };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Unknown error.";

      return { ok: false, reason: hidden(reason, app.secrets, values) };
    }
  };

// The IDs of the versions that answer visitors, or undefined when nobody can tell.
export const readLive = async (
  cloud: Cloud,
  values: Values,
): Promise<ReadonlySet<string> | undefined> => {
  try {
    return new Set(liveIn(await cloud.versions(values)).map(({ id }) => id));
  } catch {
    return undefined;
  }
};
