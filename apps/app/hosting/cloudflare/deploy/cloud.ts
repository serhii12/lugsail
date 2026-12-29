import type { DatabaseState, Missing } from "../../../database/cloudflare.ts";
import type { Values } from "../../deploy.ts";
import type { Verdict } from "../deploy-api.ts";

interface Unmade extends Missing {
  readonly canMake: boolean;
}

export interface Database extends DatabaseState {
  readonly missing: Unmade | undefined;
}

export interface Version {
  readonly id: string;
  // Undefined when it went out in another way.
  readonly commit: string | undefined;
  readonly live: boolean;
}

export type PutLive =
  | { readonly kind: "live" }
  // Only because a secret changed since that version. Nothing changed.
  | { readonly kind: "secrets-changed"; readonly says: string }
  // Nothing changed.
  | { readonly kind: "refused"; readonly says: string };

export interface CloudVersions {
  // Fails when the answers of Cloudflare do not fit together.
  readonly versions: (values: Values) => Promise<ReadonlyArray<Version>>;
  // Fails when no answer came, and then nobody knows whether it happened. "bypassed" can skip more
  // checks than the one for changed secrets.
  readonly putLive: (
    id: string,
    checks: "checked" | "bypassed",
    values: Values,
  ) => Promise<PutLive>;
}

// The secrets are in `values`. A failure is an Error with a plain sentence.
export interface Cloud extends CloudVersions {
  // An answer that is refused is a problem, and never "missing".
  readonly findDatabase: (values: Values) => Promise<Database>;
  readonly findAccount: (values: Values) => Promise<Verdict>;
  // Never a second one of this name.
  readonly make: (name: string, values: Values) => Promise<string>;
  readonly migrate: (values: Values) => Promise<void>;
  readonly ship: (commit: string, values: Values) => Promise<void>;
}
