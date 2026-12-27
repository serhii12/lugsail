import type { DatabaseState, Missing } from "../../../database/cloudflare.ts";
import type { Values } from "../../deploy.ts";

export interface Database extends DatabaseState {
  readonly missing: Missing | undefined;
}

export interface Findings {
  readonly problems: ReadonlyArray<string>;
  // What the token could not see.
  readonly notes: ReadonlyArray<string>;
}

// Workers Free takes no limits: Cloudflare refuses the upload with the code 100328.
export type AccountPlan = "paid" | "free" | "not-checked";

export interface Version {
  readonly id: string;
  // The tag of the version. Undefined when it went out in another way.
  readonly commit: string | undefined;
  // Whether it answers visitors now, all of them or a part.
  readonly live: boolean;
}

// What the Cloudflare target asks of the account. Private to it: live.ts talks to Cloudflare, and the
// tests have one in memory. The secrets are in `values`. A failure is an Error with a plain sentence.
export interface Cloud {
  // Read only. An answer that is refused is a problem, and never "missing".
  readonly findDatabase: (values: Values) => Promise<Database>;
  readonly findAddress: (values: Values) => Promise<Findings>;
  // "not-checked" when the token cannot see it.
  readonly findPlan: (values: Values) => Promise<AccountPlan>;
  readonly make: (what: string, name: string, values: Values) => Promise<void>;
  readonly migrate: (values: Values) => Promise<void>;
  // Uploads the build that is on disk, and puts it in front of visitors.
  readonly ship: (commit: string, values: Values) => Promise<void>;
  // The newest versions, first the newest, and every one that is live. None for a Worker that does not
  // exist. Fails when the answers of Cloudflare do not fit together.
  readonly versions: (values: Values) => Promise<ReadonlyArray<Version>>;
}
