import { judgePlan } from "../../hosting/cloudflare/deploy-account.ts";
import type { Verdict } from "../../hosting/cloudflare/deploy-api.ts";
import type { PlanAnswer } from "../../hosting/cloudflare/deploy-plan.ts";
import type { Cloud, Database, Version } from "../../hosting/cloudflare/deploy/cloud.ts";

export type Fault =
  // Cloudflare refuses to make the database.
  | "make"
  // It makes the database, and its answer is lost.
  | "after-make"
  // The migration fails and changes nothing.
  | "migrate"
  // Cloudflare refuses the upload.
  | "ship"
  // The version is live, and then the domain or the cron fails.
  | "after-ship"
  // The same, and the version has lost its tag.
  | "untagged"
  // The upload fails, and then Cloudflare does not answer.
  | "silence"
  // Cloudflare refuses to put a version back.
  | "put"
  // It puts it back, and no answer comes.
  | "after-put"
  // It half puts it back: another version answers now, and not the right one.
  | "wrong-put"
  // It refuses until its checks are bypassed, because a secret changed.
  | "secrets"
  // It refuses for that reason with the bypass too.
  | "secrets-always";

export interface MemoryCloud extends Cloud {
  // Every call that changes the account, in order.
  readonly writes: ReadonlyArray<string>;
  // Somebody else deploys: these are the versions now.
  readonly setVersions: (versions: ReadonlyArray<Version>) => void;
  // The commit of each upload.
  readonly shipped: ReadonlyArray<string>;
  // Undefined repairs it.
  readonly breakAt: (fault: Fault | undefined) => void;
}

interface Start {
  readonly database: Database;
  readonly address?: Verdict;
  readonly plan?: PlanAnswer;
  readonly versions?: ReadonlyArray<Version>;
  // What an Error of Cloudflare says, for a test of what comes back.
  readonly says?: string;
}

// An account in memory, for tests of the Cloudflare target.
export const memoryCloud = ({
  database,
  address = { problems: [], notes: [] },
  plan = { plan: "paid" },
  versions: first = [{ id: "v0", commit: "older", live: true }],
  says = "Cloudflare refused.",
}: Start): MemoryCloud => {
  const writes: string[] = [];
  const shipped: string[] = [];
  let versions = first;
  let { migrateTo } = database;
  let fault: Fault | undefined;
  let isMade = false;

  const failAt = (...faults: ReadonlyArray<Fault>) => {
    if (fault !== undefined && faults.includes(fault)) {
      throw new Error(says);
    }
  };

  return {
    writes,
    shipped,
    setVersions: (next) => {
      versions = next;
    },
    breakAt: (next) => {
      fault = next;
    },
    // A made one stays missing, because the ID in the commit is the old one.
    findDatabase: () =>
      Promise.resolve({
        ...database,
        problems: [...database.problems, ...(isMade ? [`It is there already. ${says}`] : [])],
        migrateTo,
      }),
    findAccount: () => {
      const { problems, notes } = judgePlan(plan);

      return Promise.resolve({
        problems: [...problems, ...address.problems],
        notes: [...notes, ...address.notes],
      });
    },
    make: async () => {
      writes.push("make");
      failAt("make");
      isMade = true;
      failAt("after-make");

      return `Commit the new ID. ${says}`;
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
    putLive: async (id, checks) => {
      writes.push(`${checks} ${id}`);

      if (fault === "secrets-always" || (fault === "secrets" && checks === "checked")) {
        return { kind: "secrets-changed", says };
      }

      if (fault === "put") {
        return { kind: "refused", says };
      }

      versions = versions.map((version) => ({
        id: version.id,
        commit: version.commit,
        live: (version.id === id) === (fault !== "wrong-put"),
      }));
      failAt("after-put", "wrong-put");

      return { kind: "live" };
    },
  };
};
