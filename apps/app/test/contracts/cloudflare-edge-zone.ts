import { describe, expect, it } from "vite-plus/test";

import {
  changesTo,
  edgeRules,
  type EdgeZone,
  type Put,
  type Stop,
} from "../../hosting/cloudflare/edge.ts";
import type { Bench, Fault, Start } from "../../hosting/cloudflare/edge/internal/memory.ts";

// A Free zone for the app at these hostnames. example.com, active and with no rule, if not said.
export type RigWith = (
  start: Start & { readonly hostnames?: ReadonlyArray<string> },
) => Promise<Bench & { readonly zone: EdgeZone }>;

const OFF = { challengeCountries: [], challengeNetworks: [] };

const RULES = edgeRules(["app.example.com"], OFF);

const WITH_COUNTRIES = edgeRules(["app.example.com"], { ...OFF, challengeCountries: ["SG"] });

const REFS = ["edge_scanners", "edge_empty_user_agent", "edge_machines"];

const NOTHING = { added: [], changed: [], removed: [] };

const whyOf = (put: Put): Stop["kind"] | undefined =>
  put.kind === "stopped" ? put.why.kind : undefined;

export const edgeZoneContract = (kind: string, rigWith: RigWith): void => {
  describe(`the rules on ${kind}`, () => {
    it("go on a zone that never had one, and a second run writes nothing", async () => {
      const { zone, names, writes } = await rigWith({});

      expect(await zone.read()).toEqual({ kind: "read", ours: [], edited: [], others: 0 });
      expect(writes()).toBe(0);
      expect(await zone.put(RULES)).toEqual({ kind: "put", done: { ...NOTHING, added: REFS } });
      expect(names()).toEqual(REFS);
      expect(await zone.read()).toEqual({ kind: "read", ours: RULES, edited: [], others: 0 });
      expect(await zone.put(RULES)).toEqual({ kind: "same" });
      expect(writes()).toBe(3);
    });

    it("go behind the rules of a person, which are counted and stay as they are", async () => {
      const { zone, names } = await rigWith({ theirs: ["mine", "also mine"] });

      expect(await zone.put(RULES)).toMatchObject({ kind: "put" });
      expect(names()).toEqual(["mine", "also mine", ...REFS]);
      expect(await zone.read()).toMatchObject({ kind: "read", others: 2 });
      expect(await zone.put([])).toEqual({ kind: "put", done: { ...NOTHING, removed: REFS } });
      expect(names()).toEqual(["mine", "also mine"]);
    });

    it("get back their text, and are on again", async () => {
      const { zone, names, turnOff, rewrite } = await rigWith({ theirs: ["mine"] });
      const changed = ["edge_scanners", "edge_machines"];

      await zone.put(RULES);
      turnOff("edge_scanners");
      rewrite("edge_machines");

      const found = await zone.read();

      expect(found).toMatchObject({ kind: "read", edited: ["edge_scanners"], others: 1 });
      expect(found.kind === "read" && changesTo(found, RULES)).toEqual({ ...NOTHING, changed });
      expect(await zone.put(RULES)).toEqual({ kind: "put", done: { ...NOTHING, changed } });
      expect(await zone.read()).toEqual({ kind: "read", ours: RULES, edited: [], others: 1 });
      expect(names()).toEqual(["mine", ...REFS]);
    });

    it("lose only the one whose setting is off again", async () => {
      const { zone, names } = await rigWith({ theirs: ["mine"] });

      await zone.put(WITH_COUNTRIES);

      expect(names()).toEqual(["mine", ...REFS, "edge_countries"]);
      expect(await zone.put(RULES)).toEqual({
        kind: "put",
        done: { ...NOTHING, removed: ["edge_countries"] },
      });
      expect(names()).toEqual(["mine", ...REFS]);
    });

    it("stop when the plan is full, and take no place of a person", async () => {
      const theirs = ["a", "b", "c"];
      const { zone, names } = await rigWith({ theirs });

      expect(await zone.put(RULES)).toEqual({
        kind: "stopped",
        why: { kind: "no-room", ref: "edge_machines" },
        done: { ...NOTHING, added: ["edge_scanners", "edge_empty_user_agent"] },
      });
      expect(names()).toEqual([...theirs, "edge_scanners", "edge_empty_user_agent"]);
    });
  });

  describe(`the zone, on ${kind}`, () => {
    it.each([
      ["of another domain", { name: "example.org" }, "wrong-zone"],
      ["whose name only ends the same", { name: "ple.com" }, "wrong-zone"],
      [
        "that holds only one of the hostnames",
        { hostnames: ["app.example.com", "app.example.org"] },
        "wrong-zone",
      ],
      ["of an app with no hostname", { hostnames: [] }, "wrong-zone"],
      ["that is not active", { active: false }, "not-active"],
      ["that does not exist", { exists: false }, "no-zone"],
    ] as const)("%s gets no rule", async (_name, start, why) => {
      const { zone, writes } = await rigWith(start);

      expect(await zone.read()).toMatchObject({ kind: "stopped", why: { kind: why } });
      expect(await zone.put(RULES)).toMatchObject({ why: { kind: why }, done: NOTHING });
      expect(writes()).toBe(0);
    });

    it("can have the hostname as its own name", async () => {
      const { zone } = await rigWith({ name: "app.example.com" });

      expect(await zone.put(RULES)).toMatchObject({ kind: "put" });
    });
  });

  describe(`a fault of Cloudflare, on ${kind}`, () => {
    it.each([
      ["denied", { kind: "denied" }],
      ["outage", { kind: "unknown", tryAgain: true }],
      ["garbage", { kind: "unknown", tryAgain: false }],
    ] as const)("never means that nothing is there: %s", async (fault, why) => {
      const { zone, writes, breakAt } = await rigWith({ theirs: ["mine"] });

      breakAt(fault);

      expect(await zone.read()).toMatchObject({ kind: "stopped", why });
      expect(await zone.put(RULES)).toMatchObject({ kind: "stopped", why, done: NOTHING });
      expect(writes()).toBe(0);
    });

    it.each<readonly [Fault, Stop["kind"]]>([
      ["read-only", "denied"],
      ["refuses", "refused"],
    ])("stops at the first write: %s", async (fault, why) => {
      const { zone, names, breakAt } = await rigWith({ theirs: ["mine"] });

      breakAt(fault);

      const put = await zone.put(RULES);

      expect(whyOf(put)).toBe(why);
      expect(put).toMatchObject({ done: NOTHING });
      expect(names()).toEqual(["mine"]);
    });

    it("that loses an answer stops, and the next run does only what is left", async () => {
      const { zone, names, breakAt } = await rigWith({ theirs: ["mine"] });

      breakAt("lost-answer");

      expect(await zone.put(RULES)).toMatchObject({ why: { kind: "unknown", tryAgain: true } });
      expect(await zone.put(RULES)).toMatchObject({ kind: "put" });
      expect(names()).toEqual(["mine", ...REFS]);
    });

    it.each<readonly [Fault, Stop]>([
      ["moves-others", { kind: "others-changed" }],
      ["drops-ref", { kind: "not-kept", ref: "edge_scanners" }],
    ])("is seen right after the first write: %s", async (fault, why) => {
      const { zone, writes, breakAt } = await rigWith({ theirs: ["a", "b"] });

      breakAt(fault);

      expect(await zone.put(RULES)).toEqual({ kind: "stopped", why, done: NOTHING });
      expect(writes()).toBe(1);
    });
  });
};
