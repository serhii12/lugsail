import type { Missing } from "../../../database/cloudflare.ts";
import type { Values } from "../../deploy.ts";

export interface Database {
  readonly missing: Missing | undefined;
  readonly problems: ReadonlyArray<string>;
  // The newest migration, or undefined when nothing is left to do.
  readonly migrateTo: string | undefined;
}

export interface Address {
  readonly problems: ReadonlyArray<string>;
  // What the token could not see.
  readonly notes: ReadonlyArray<string>;
}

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
  readonly findAddress: (values: Values) => Promise<Address>;
  readonly make: (what: string, name: string, values: Values) => Promise<void>;
  readonly migrate: (values: Values) => Promise<void>;
  // Uploads the build that is on disk, and puts it in front of visitors.
  readonly ship: (commit: string, values: Values) => Promise<void>;
  // The newest versions, first the newest, and every one that is live. None for a Worker that does not
  // exist. Fails when the answers of Cloudflare do not fit together.
  readonly versions: (values: Values) => Promise<ReadonlyArray<Version>>;
}
