import type { Reply } from "./deploy-github-api.ts";
import { Stop } from "./stop.ts";

// The one branch that may deploy.
export const BRANCH = "main";

// How a write ended. "kept" is a value that the organisation holds in place, and that is right already.
// "impossible" is one that this repo cannot have, and "locked" one that is wrong and that only the organisation
// can change. All but "set" have a sentence for the person.
export type Outcome =
  | { readonly kind: "set" }
  | { readonly kind: "kept" | "impossible" | "locked"; readonly says: string };

export interface Setting {
  readonly name: string;
  // What a write would change, as lines for the person. None when it is right already.
  readonly changes: ReadonlyArray<string>;
  // Throws a Stop when GitHub refuses.
  readonly write: () => Promise<Outcome>;
}

export const SET: Outcome = { kind: "set" };

// After a read, with the answers that a login without the right gets there.
export const checkMaySee = ({ status }: Reply, refusals: ReadonlyArray<number>): void => {
  if (status !== undefined && refusals.includes(status)) {
    throw new Stop(
      "Your gh login may not see the settings of this repo. Run gh auth login again, or give your own token the scope repo. A fine-grained token needs Administration (read and write) and Actions (read).",
    );
  }
};

// After a write.
export const orStop = (reply: Reply, what: string): void => {
  if (!reply.ok) {
    throw new Stop(`GitHub did not set ${what}. ${reply.says}`);
  }
};
