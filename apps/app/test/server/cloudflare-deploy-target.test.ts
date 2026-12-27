import { describe, expect, it } from "vite-plus/test";

import { questionAfter } from "../../hosting/cloudflare/deploy-question.ts";
import { targetOn } from "../../hosting/cloudflare/deploy/release.ts";
import { deployTargetContract, type RigWith } from "../contracts/deploy-target.ts";
import { type Fault, memoryCloud } from "../support/cloudflare-cloud.ts";

const KINDS = { make: "provision", migrate: "migrate", ship: "ship" } as const;

const MISSING = {
  what: "database",
  fix: "Create the database, then put its ID in made.json.",
  canMake: false,
};

const app = (...problems: ReadonlyArray<string>) => ({
  name: "harbor",
  problems: () => problems,
  secrets: ["SESSION_SECRET"],
});

const FAULTS = {
  make: "make",
  "lost-make": "after-make",
  migrate: "migrate",
  ship: "ship",
  "half-done": "after-ship",
  "lost-answer": "silence",
  none: undefined,
} as const;

const rigWith: RigWith = ({ problem, missing = false, leaks = "session-secret" }) => {
  const cloud = memoryCloud({
    database: {
      missing: missing
        ? { ...MISSING, canMake: true, fix: `${MISSING.fix} Not ${leaks}.` }
        : undefined,
      problems: [],
      notes: [`Not checked: the database, with ${leaks}.`],
      migrateTo: "0002_add_notes.sql",
    },
    address: { problems: [], notes: [`Not checked: ${leaks}.`] },
    says: `Cloudflare refused ${leaks}.`,
  });

  return {
    target: targetOn(cloud, app(...(problem === undefined ? [] : [problem]))),
    values: { SESSION_SECRET: leaks, OTHER: "" },
    writes: () =>
      cloud.writes.map((write) =>
        write === "migrate" || write === "ship" ? KINDS[write] : KINDS.make,
      ),
    shipped: () => cloud.shipped,
    breakAt: (fault) => {
      cloud.breakAt(FAULTS[fault]);
    },
  };
};

deployTargetContract("Cloudflare", rigWith);

const READY = {
  missing: undefined,
  problems: [],
  notes: [],
  migrateTo: "0002_add_notes.sql",
};

const NO_RIGHT = { plan: "not-checked", reason: "No right.", tryAgain: false } as const;

describe("the Cloudflare target", () => {
  it("does not make what only a person can make by hand, and says how", async () => {
    const cloud = memoryCloud({ database: { ...READY, missing: MISSING } });
    const target = targetOn(cloud, app());

    expect(await target.plan({})).toMatchObject({
      problems: ["Not made yet: database, for harbor."],
      notes: [MISSING.fix],
      steps: [{ kind: "migrate" }, { kind: "ship" }],
    });
    expect(await target.release("abc", {}, "person")).toEqual({
      kind: "not-ready",
      problems: [MISSING.fix],
    });
    expect(await target.release("abc", {}, "pipeline")).toEqual({
      kind: "not-ready",
      problems: [MISSING.fix],
    });
    expect(cloud.writes).toEqual([]);
  });

  it("stops once the database is made, because the commit does not hold its ID", async () => {
    const cloud = memoryCloud({
      database: { ...READY, missing: { ...MISSING, canMake: true } },
      says: "It is ID 1.",
    });

    const target = targetOn(cloud, app());

    expect(await target.release("abc", {}, "person")).toEqual({
      kind: "made",
      done: [{ kind: "provision", what: "database", name: "harbor" }],
      next: "Commit the new ID. It is ID 1.",
    });
    expect((await target.release("abc", {}, "person")).kind).toBe("not-ready");
    expect(cloud.writes).toEqual(["make"]);
  });

  it("does not migrate twice when only the ship step is left", async () => {
    const cloud = memoryCloud({ database: READY });
    const target = targetOn(cloud, app());

    cloud.breakAt("ship");
    await target.release("abc", {}, "person");
    cloud.breakAt(undefined);

    expect(await target.release("abc", {}, "person")).toEqual({
      kind: "released",
      done: [{ kind: "ship" }],
    });
    expect(cloud.writes).toEqual(["migrate", "ship", "ship"]);
  });

  it.each<Fault>(["after-ship", "untagged", "silence"])(
    "does not say that the old release answers after %s",
    async (fault) => {
      const cloud = memoryCloud({ database: READY });

      cloud.breakAt(fault);

      expect(await targetOn(cloud, app()).release("abc", {}, "person")).toMatchObject({
        kind: "uncertain",
      });
    },
  );

  it("refuses an address in use, and leaves one that it cannot check to a person", async () => {
    const used = memoryCloud({
      database: READY,
      address: { problems: ["app.example.com belongs to the Worker shop."], notes: [] },
    });

    const unseen = memoryCloud({
      database: READY,
      address: { problems: [], notes: ["Not checked: app.example.com."] },
    });

    expect((await targetOn(used, app()).release("abc", {}, "pipeline")).kind).toBe("not-ready");
    expect(used.writes).toEqual([]);

    const target = targetOn(unseen, app());

    expect(await target.plan({})).toMatchObject({
      problems: [],
      notes: ["Not checked: app.example.com."],
    });
    expect((await target.release("abc", {}, "pipeline")).kind).toBe("released");
  });

  it("migrates nothing on Workers Free, which would refuse the build", async () => {
    const cloud = memoryCloud({ database: READY, plan: { plan: "free" } });

    expect(await targetOn(cloud, app()).release("abc", {}, "pipeline")).toEqual({
      kind: "not-ready",
      problems: [expect.stringContaining("has no Workers Paid plan")],
    });
    expect(cloud.writes).toEqual([]);
  });

  it("leaves a plan that it cannot see to a person, in a note and in the question", async () => {
    const plan = await targetOn(memoryCloud({ database: READY, plan: NO_RIGHT }), app()).plan({});

    expect(plan.problems).toEqual([]);
    expect(plan.notes).toEqual([expect.stringContaining("Not checked: whether the account")]);
    expect(questionAfter(plan.notes, [])).toContain("need Workers Paid");
  });

  it("says nothing of the plan on Workers Paid", async () => {
    const cloud = memoryCloud({ database: READY, plan: { plan: "paid" } });
    const { problems, notes } = await targetOn(cloud, app()).plan({});

    expect({ problems, notes }).toEqual({ problems: [], notes: [] });
    expect(questionAfter(notes, [])).not.toContain("Workers Paid");
  });

  it("cannot roll back yet, and says where the steps are", async () => {
    const cloud = memoryCloud({ database: READY });

    expect(await targetOn(cloud, app()).rollBack("abc", {})).toMatchObject({ kind: "failed" });
    expect(cloud.writes).toEqual([]);
  });
});
