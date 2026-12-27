// only: cloudflare
import { describe, expect, it } from "vite-plus/test";

import type { DeployTarget, Released, Runner, Step, Values } from "../../hosting/deploy.ts";

interface Rig {
  readonly target: DeployTarget;
  // Everything that a release needs.
  readonly values: Values;
  // Every write to the account of the host, in order, by the kind of its step.
  readonly writes: () => ReadonlyArray<Step["kind"]>;
  // The next runs meet this fault. "none" repairs the host.
  readonly breakAt: (fault: "migrate" | "ship" | "lost-answer" | "none") => void;
}

// A host whose app is ready, with one migration to run.
export type RigWith = (state: {
  // A setting that a person must fix.
  readonly problem?: string;
  // Something that the app needs is not there yet.
  readonly missing?: boolean;
  // Every text of the host holds this value, which is one of the secrets.
  readonly leaks?: string;
}) => Rig;

const RUNNERS: ReadonlyArray<Runner> = ["person", "pipeline"];

const kinds = (steps: ReadonlyArray<Step>) => steps.map(({ kind }) => kind);

const doneOf = (released: Released) => ("done" in released ? kinds(released.done) : undefined);

export const deployTargetContract = (host: string, rigWith: RigWith): void => {
  describe(`a release on ${host}`, () => {
    it("is planned without a change", async () => {
      const { target, values, writes } = rigWith({});
      const plan = await target.plan(values);

      expect(plan.problems).toEqual([]);
      expect(kinds(plan.steps)).toEqual(["migrate", "ship"]);
      expect(writes()).toEqual([]);
    });

    it.each(RUNNERS)("migrates, then ships, for a %s", async (runner) => {
      const { target, values, writes } = rigWith({});
      const { steps } = await target.plan(values);

      expect(await target.release("abc", values, runner)).toEqual({
        kind: "released",
        done: steps,
      });
      expect(writes()).toEqual(["migrate", "ship"]);
    });

    it.each(RUNNERS)("changes nothing with a problem, for a %s", async (runner) => {
      const { target, values, writes } = rigWith({ problem: "The name is empty." });

      expect((await target.plan(values)).problems).toEqual(["The name is empty."]);
      expect(await target.release("abc", values, runner)).toEqual({
        kind: "not-ready",
        problems: ["The name is empty."],
      });
      expect(writes()).toEqual([]);
    });

    it("is planned with no values at all", async () => {
      const { target, writes } = rigWith({ problem: "The name is empty." });

      expect((await target.plan({})).problems).toContain("The name is empty.");
      expect(writes()).toEqual([]);
    });

    it("never makes a missing thing in the pipeline", async () => {
      const { target, values, writes } = rigWith({ missing: true });
      const { steps } = await target.plan(values);

      expect(kinds(steps)).toEqual(["provision", "migrate", "ship"]);
      expect(await target.release("abc", values, "pipeline")).toEqual({
        kind: "needs-a-person",
        steps: steps.slice(0, 1),
      });
      expect(writes()).toEqual([]);
    });

    it("ships nothing after a migration that failed, and a second run goes on", async () => {
      const { target, values, writes, breakAt } = rigWith({});

      breakAt("migrate");

      expect(await target.release("abc", values, "person")).toMatchObject({
        kind: "failed",
        at: { kind: "migrate" },
        done: [],
      });
      expect(writes()).toEqual(["migrate"]);

      breakAt("none");

      expect(doneOf(await target.release("abc", values, "person"))).toEqual(["migrate", "ship"]);
    });

    it("says that the old release answers when the host refused the build", async () => {
      const { target, values, breakAt } = rigWith({});

      breakAt("ship");

      const released = await target.release("abc", values, "person");

      expect(released).toMatchObject({ kind: "failed", at: { kind: "ship" } });
      expect(doneOf(released)).toEqual(["migrate"]);

      breakAt("none");

      const second = await target.release("abc", values, "person");

      expect(second.kind).toBe("released");
      expect(doneOf(second)).toContain("ship");
    });

    it("is uncertain, and no success, when the answer to the ship step is lost", async () => {
      const { target, values, breakAt } = rigWith({});

      breakAt("lost-answer");

      const released = await target.release("abc", values, "person");

      expect(released.kind).toBe("uncertain");
      expect(doneOf(released)).toEqual(["migrate"]);
    });

    it("shows no secret, whatever the host says", async () => {
      const leaks = "planted-secret-value";
      const { target, values, breakAt } = rigWith({ leaks });
      const refused = rigWith({ leaks, problem: `The value ${leaks} is wrong.` });

      breakAt("migrate");

      const migrated = await target.release("abc", values, "person");

      breakAt("ship");

      const texts = [
        migrated,
        await target.release("abc", values, "person"),
        await target.plan(values),
        await refused.target.plan(values),
        await refused.target.release("abc", values, "person"),
        await target.rollBack("abc", values),
      ].map((answer) => JSON.stringify(answer));

      expect(Object.values(values)).toContain(leaks);
      expect(migrated.kind).toBe("failed");
      expect(texts.filter((text) => text.includes(leaks))).toEqual([]);
    });
  });
};
// end
