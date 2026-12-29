import type { Reply } from "./deploy-github-api.ts";
import { Stop } from "./stop.ts";

export const BRANCH = "main";

// "kept" is right already, "impossible" is not for this repo, and "locked" is wrong but only the
// organisation can change it.
export type Outcome =
  | { readonly kind: "set" }
  | { readonly kind: "kept" | "impossible" | "locked"; readonly says: string };

export interface Setting {
  readonly name: string;
  readonly changes: ReadonlyArray<string>;
  // Throws a Stop when GitHub refuses.
  readonly write: () => Promise<Outcome>;
}

export const SET: Outcome = { kind: "set" };

export const checkMaySee = ({ status }: Reply, refusals: ReadonlyArray<number>): void => {
  if (status !== undefined && refusals.includes(status)) {
    throw new Stop(
      "Your gh login may not see the settings of this repo. Run gh auth login again, or give your own token the scope repo. A fine-grained token needs Administration (read and write) and Actions (read).",
    );
  }
};

export const orStop = (reply: Reply, what: string): void => {
  if (!reply.ok) {
    throw new Stop(`GitHub did not set ${what}. ${reply.says}`);
  }
};
