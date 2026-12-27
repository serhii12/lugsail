import { judgePlan } from "../../hosting/cloudflare/deploy-account.ts";
import type { Verdict } from "../../hosting/cloudflare/deploy-api.ts";
import type { PlanAnswer } from "../../hosting/cloudflare/deploy-plan.ts";
import type { Cloud, Database, Version } from "../../hosting/cloudflare/deploy/cloud.ts";

export type Fault =
  // The migration fails and changes nothing.
  | "migrate"
  // Cloudflare refuses the upload.
  | "ship"
  // The version is live, and then the domain or the cron fails.
  | "after-ship"
  // The same, and the version has lost its tag.
  | "untagged"
  // The upload fails, and then Cloudflare does not answer.
  | "silence";

export interface MemoryCloud extends Cloud {
  // Every call that changes the account, in order.
  readonly writes: ReadonlyArray<string>;
  // The commit of each upload.
  readonly shipped: ReadonlyArray<string>;
  // Undefined repairs it.
  readonly breakAt: (fault: Fault | undefined) => void;
}

interface Start {
  readonly database: Database;
  readonly address?: Verdict;
  readonly plan?: PlanAnswer;
  // What an Error of Cloudflare says, for a test of what comes back.
  readonly says?: string;
}

// An account in memory, for tests of the Cloudflare target.
export const memoryCloud = ({
  database,
  address = { problems: [], notes: [] },
  plan = { plan: "paid" },
  says = "Cloudflare refused.",
}: Start): MemoryCloud => {
  const writes: string[] = [];
  const shipped: string[] = [];
  let versions: ReadonlyArray<Version> = [{ id: "v0", commit: "older", live: true }];
  let { migrateTo } = database;
  let fault: Fault | undefined;

  const failAt = (...faults: ReadonlyArray<Fault>) => {
    if (fault !== undefined && faults.includes(fault)) {
      throw new Error(says);
    }
  };

  return {
    writes,
    shipped,
    breakAt: (next) => {
      fault = next;
    },
    findDatabase: () => Promise.resolve({ ...database, migrateTo }),
    findAccount: () => {
      const { problems, notes } = judgePlan(plan);

      return Promise.resolve({
        problems: [...problems, ...address.problems],
        notes: [...notes, ...address.notes],
      });
    },
    make: (what) => {
      writes.push(`make ${what}`);

      return Promise.resolve();
    },
    migrate: async () => {
      writes.push("migrate");
      failAt("migrate");
      migrateTo = undefined;
    },
    ship: async (commit) => {
      writes.push("ship");
      shipped.push(commit);
      failAt("ship", "silence");
      versions = [
        {
          id: `v${versions.length}`,
          commit: fault === "untagged" ? undefined : commit,
          live: true,
        },
        ...versions.map((version) => ({ ...version, live: false })),
      ];
      failAt("after-ship", "untagged");
    },
    versions: async () => {
      failAt("silence");

      return versions;
    },
  };
};
