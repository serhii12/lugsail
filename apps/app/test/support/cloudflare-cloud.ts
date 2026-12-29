import type { Verdict } from "../../hosting/cloudflare/deploy-api.ts";
import type { Cloud, Database, Version } from "../../hosting/cloudflare/deploy/cloud.ts";

export type Fault =
  | "make"
  | "after-make"
  | "migrate"
  | "ship"
  | "after-ship"
  | "untagged"
  | "silence"
  | "put"
  | "after-put"
  | "wrong-put"
  | "secrets"
  | "secrets-always";

export interface MemoryCloud extends Cloud {
  readonly writes: ReadonlyArray<string>;
  readonly setVersions: (versions: ReadonlyArray<Version>) => void;
  readonly shipped: ReadonlyArray<string>;
  readonly breakAt: (fault: Fault | undefined) => void;
}

interface Start {
  readonly database: Database;
  readonly address?: Verdict;
  readonly versions?: ReadonlyArray<Version>;
  readonly says?: string;
}

export const memoryCloud = ({
  database,
  address = { problems: [], notes: [] },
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
    findDatabase: () =>
      Promise.resolve({
        ...database,
        problems: [...database.problems, ...(isMade ? [`It is there already. ${says}`] : [])],
        migrateTo,
      }),
    findAccount: () => Promise.resolve(address),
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
