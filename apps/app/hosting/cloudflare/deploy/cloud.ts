import type { DatabaseState, Missing } from "../../../database/cloudflare.ts";
import type { Values } from "../../deploy.ts";
import type { Verdict } from "../deploy-api.ts";

interface Unmade extends Missing {
  // Whether `make` can make it. If not, a person does it by hand.
  readonly canMake: boolean;
}

export interface Database extends DatabaseState {
  readonly missing: Unmade | undefined;
}

export interface Version {
  readonly id: string;
  // The tag of the version. Undefined when it went out in another way.
  readonly commit: string | undefined;
  // Whether it answers visitors now, all of them or a part.
  readonly live: boolean;
}

export type PutLive =
  | { readonly kind: "live" }
  // Cloudflare refused, only because a secret changed since that version. Nothing changed. `says` is its
  // own sentence, which names the secrets.
  | { readonly kind: "secrets-changed"; readonly says: string }
  // It refused for another reason, or for more than one. Nothing changed.
  | { readonly kind: "refused"; readonly says: string };

// All that a rollback needs of the account.
export interface CloudVersions {
  // The newest versions, first the newest, and every one that is live. None for a Worker that does not
  // exist. Fails when the answers of Cloudflare do not fit together.
  readonly versions: (values: Values) => Promise<ReadonlyArray<Version>>;
  // Puts this version in front of every visitor, and changes nothing else. Fails when no answer came, and
  // then nobody knows whether it happened. "bypassed" skips the check of
  // Cloudflare for changed secrets, and can skip others.
  readonly putLive: (
    id: string,
    checks: "checked" | "bypassed",
    values: Values,
  ) => Promise<PutLive>;
}

// What the Cloudflare target asks of the account. Private to it: live.ts talks to Cloudflare, and the
// tests have one in memory. The secrets are in `values`. A failure is an Error with a plain sentence.
export interface Cloud extends CloudVersions {
  // Read only. An answer that is refused is a problem, and never "missing".
  readonly findDatabase: (values: Values) => Promise<Database>;
  // Whether the account can take the Worker, at its hostnames.
  readonly findAccount: (values: Values) => Promise<Verdict>;
  // Makes the missing database, never a second one of this name, and says what a person does next.
  readonly make: (name: string, values: Values) => Promise<string>;
  readonly migrate: (values: Values) => Promise<void>;
  // Uploads the build that is on disk, and puts it in front of visitors.
  readonly ship: (commit: string, values: Values) => Promise<void>;
}
