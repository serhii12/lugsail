import { describe, expect, it } from "vite-plus/test";

import {
  changesTo,
  type EdgeApp,
  edgeRules,
  type EdgeRule,
  type EdgeZone,
  type Put,
  type Stop,
} from "../../hosting/cloudflare/edge.ts";

export type Fault =
  | "denied"
  | "read-only"
  | "outage"
  | "garbage"
  | "lost-answer"
  | "refuses"
  | "drops-ref"
  | "moves-others"
  | "undoes-first"
  | "fills-up";

export interface Start {
  readonly name?: string;
  readonly active?: boolean;
  readonly exists?: boolean;
  readonly paid?: boolean;
  readonly theirs?: ReadonlyArray<string | EdgeRule>;
}

export interface Bench {
  readonly names: () => ReadonlyArray<string>;
  readonly texts: () => ReadonlyArray<string>;
  readonly writes: () => number;
  readonly breakAt: (fault: Fault | undefined) => void;
  readonly turnOff: (ref: string) => void;
  readonly rewrite: (ref: string) => void;
}

export type RigWith = (
  start: Start,
) => Promise<Bench & { readonly zoneOf: (app: EdgeApp) => EdgeZone }>;

const OFF = { challengeCountries: [], challengeNetworks: [] };

const APP: EdgeApp = { name: "harbor", domains: ["app.example.com"] };

const RULES = edgeRules(APP, OFF);

const WITH_COUNTRIES = edgeRules(APP, { ...OFF, challengeCountries: ["SG"] });

const WITH_NETWORKS = edgeRules(APP, { ...OFF, challengeNetworks: [64_496] });

const REFS = RULES.map(({ ref }) => ref);

const [SCANNERS = "", EMPTY_USER_AGENT = "", MACHINES = ""] = REFS;

const COUNTRIES = WITH_COUNTRIES[3]?.ref ?? "";

const NETWORKS = WITH_NETWORKS[3]?.ref ?? "";

const refsIn = (rules: ReadonlyArray<EdgeRule>) => rules.map(({ ref }) => ref);

const NOTHING = { added: [], changed: [], removed: [] };

const whyOf = (put: Put): Stop["kind"] | undefined =>
  put.kind === "stopped" ? put.why.kind : undefined;

const like = (ref: string, change: Partial<EdgeRule>): EdgeRule => ({
  kind: "block",
  ref,
  does: "Mine.",
  when: "ssl",
  ...change,
});

export const edgeZoneContract = (kind: string, rigWith: RigWith): void => {
  const rigFor = async (start: Start, app = APP) => {
    const { zoneOf, ...bench } = await rigWith(start);

    return { ...bench, zone: zoneOf(app) };
  };

  describe(`the rules on ${kind}`, () => {
    it("go on a zone that never had one, and a second run writes nothing", async () => {
      const { zone, names, writes } = await rigFor({});

      expect(await zone.read()).toEqual({ kind: "read", ours: [], edited: [], others: 0 });
      expect(writes()).toBe(0);
      expect(await zone.put(RULES)).toEqual({ kind: "put", done: { ...NOTHING, added: REFS } });
      expect(names()).toEqual(REFS);
      expect(await zone.read()).toEqual({ kind: "read", ours: RULES, edited: [], others: 0 });
      expect(await zone.put(RULES)).toEqual({ kind: "same" });
      expect(writes()).toBe(3);
    });

    it("go behind the rules of a person, which are counted and stay as they are", async () => {
      const { zone, names } = await rigFor({ theirs: ["mine", "also mine"] });

      expect(await zone.put(RULES)).toMatchObject({ kind: "put" });
      expect(names()).toEqual(["mine", "also mine", ...REFS]);
      expect(await zone.read()).toMatchObject({ kind: "read", others: 2 });
      expect(await zone.put([])).toEqual({ kind: "put", done: { ...NOTHING, removed: REFS } });
      expect(names()).toEqual(["mine", "also mine"]);
    });

    it("get back their text, and are on again", async () => {
      const { zone, names, turnOff, rewrite } = await rigFor({ theirs: ["mine"] });
      const changed = [SCANNERS, MACHINES];

      await zone.put(RULES);
      turnOff(SCANNERS);
      rewrite(MACHINES);

      const found = await zone.read();

      expect(found).toMatchObject({ kind: "read", edited: [SCANNERS], others: 1 });
      expect(found.kind === "read" && changesTo(found, RULES)).toEqual({ ...NOTHING, changed });
      expect(await zone.put(RULES)).toEqual({ kind: "put", done: { ...NOTHING, changed } });
      expect(await zone.read()).toEqual({ kind: "read", ours: RULES, edited: [], others: 1 });
      expect(names()).toEqual(["mine", ...REFS]);
    });

    it("lose only the one whose setting is off again", async () => {
      const { zone, names } = await rigFor({ theirs: ["mine"] });

      await zone.put(WITH_COUNTRIES);

      expect(names()).toEqual(["mine", ...REFS, COUNTRIES]);
      expect(await zone.put(RULES)).toEqual({
        kind: "put",
        done: { ...NOTHING, removed: [COUNTRIES] },
      });
      expect(names()).toEqual(["mine", ...REFS]);
    });

    it("stop before the first write when the plan has no room for all of them", async () => {
      const { zone, texts, writes } = await rigFor({ theirs: ["a", "b", "c"] });
      const before = texts();

      expect(await zone.put(RULES)).toEqual({
        kind: "stopped",
        why: { kind: "no-room", needed: 6, room: 5 },
        done: NOTHING,
      });
      expect(writes()).toBe(0);
      expect(texts()).toEqual(before);
    });

    it("take the place of one that goes, on a full zone", async () => {
      const { zone, names } = await rigFor({ theirs: ["mine"] });

      await zone.put(WITH_COUNTRIES);

      expect(names()).toHaveLength(5);
      expect(await zone.put(WITH_NETWORKS)).toEqual({
        kind: "put",
        done: { ...NOTHING, added: [NETWORKS], removed: [COUNTRIES] },
      });
      expect(names()).toEqual(["mine", ...REFS, NETWORKS]);
    });

    it("can change and go on a zone that holds more than its plan has room for", async () => {
      const theirs = ["a", "b", "c", "d", "e"];
      const { zone, names } = await rigFor({ theirs: [...theirs, like(SCANNERS, {})] });

      expect(await zone.put(RULES.slice(0, 1))).toEqual({
        kind: "put",
        done: { ...NOTHING, changed: [SCANNERS] },
      });
      expect(await zone.put([])).toEqual({
        kind: "put",
        done: { ...NOTHING, removed: [SCANNERS] },
      });
      expect(names()).toEqual(theirs);
    });

    it("stop when someone else fills the zone between the look and the write", async () => {
      const { zone, names, writes, breakAt } = await rigFor({ theirs: ["mine"] });

      breakAt("fills-up");

      expect(await zone.put(RULES)).toEqual({
        kind: "stopped",
        why: { kind: "no-room", needed: 8, room: 5 },
        done: NOTHING,
      });
      expect(names()).toEqual(["mine", "late-1", "late-2", "late-3", "late-4"]);
      expect(writes()).toBe(0);
    });
  });

  describe(`the rules of a person that look like ours, on ${kind}`, () => {
    const { does = "", when = "" } = RULES[0] ?? {};

    const theirs = [
      like("same-description", { does }),
      like("same-rule", { when }),
      like(`${SCANNERS}_copy`, {}),
      like("edge_custom", {}),
      like("edge_scanners", { does, when }),
      like(SCANNERS.replace("harbor", "harbors"), { does, when }),
      like(SCANNERS.toUpperCase(), { does, when }),
    ];

    it("are counted, and stay as they are and where they are", async () => {
      const { zone, names, texts } = await rigFor({ paid: true, theirs });
      const before = texts();

      expect(await zone.read()).toEqual({ kind: "read", ours: [], edited: [], others: 7 });
      expect(await zone.put(RULES)).toEqual({ kind: "put", done: { ...NOTHING, added: REFS } });
      expect(names()).toEqual([...refsIn(theirs), ...REFS]);
      expect(texts().slice(0, 7)).toEqual(before);
      expect(await zone.put([])).toEqual({ kind: "put", done: { ...NOTHING, removed: REFS } });
      expect(texts()).toEqual(before);
    });
  });

  describe(`two apps on one zone, on ${kind}`, () => {
    const SETTINGS = { challengeCountries: ["SG"], challengeNetworks: [64_496] };
    const SHOP: EdgeApp = { name: "shop", domains: ["shop.example.com"] };
    const ours = edgeRules(APP, SETTINGS);
    const shops = edgeRules(SHOP, SETTINGS);

    it("never touch the rules of each other", async () => {
      const { zoneOf, names } = await rigWith({ paid: true, theirs: ["mine"] });
      const [app, shop] = [zoneOf(APP), zoneOf(SHOP)];

      await shop.put(shops);

      expect(await app.read()).toEqual({ kind: "read", ours: [], edited: [], others: 6 });
      expect(await app.put(ours)).toMatchObject({
        kind: "put",
        done: { changed: [], removed: [] },
      });
      expect(names()).toEqual(["mine", ...refsIn(shops), ...refsIn(ours)]);
      expect(await shop.read()).toEqual({ kind: "read", ours: shops, edited: [], others: 6 });

      expect(await app.put(RULES)).toMatchObject({ kind: "put" });
      expect(await shop.read()).toMatchObject({ ours: shops });
      expect(await shop.put([])).toMatchObject({ kind: "put" });
      expect(names()).toEqual(["mine", ...REFS]);
    });
  });

  describe(`the zone, on ${kind}`, () => {
    it.each([
      ["of another domain", { name: "example.org" }, APP.domains, "wrong-zone"],
      ["whose name only ends the same", { name: "ple.com" }, APP.domains, "wrong-zone"],
      [
        "that holds only one of the hostnames",
        {},
        ["app.example.com", "app.example.org"],
        "wrong-zone",
      ],
      ["of an app with no hostname", {}, [], "wrong-zone"],
      ["that is not active", { active: false }, APP.domains, "not-active"],
      ["that does not exist", { exists: false }, APP.domains, "no-zone"],
    ] as const)("%s gets no rule", async (_name, start, domains, why) => {
      const { zone, writes } = await rigFor(start, { ...APP, domains });

      expect(await zone.read()).toMatchObject({ kind: "stopped", why: { kind: why } });
      expect(await zone.put(RULES)).toMatchObject({ why: { kind: why }, done: NOTHING });
      expect(writes()).toBe(0);
    });

    it("can have the hostname as its own name", async () => {
      const { zone } = await rigFor({ name: "app.example.com" });

      expect(await zone.put(RULES)).toMatchObject({ kind: "put" });
    });
  });

  describe(`a fault of Cloudflare, on ${kind}`, () => {
    it.each([
      ["denied", { kind: "denied" }],
      ["outage", { kind: "unknown", tryAgain: true }],
      ["garbage", { kind: "unknown", tryAgain: false }],
    ] as const)("never means that nothing is there: %s", async (fault, why) => {
      const { zone, writes, breakAt } = await rigFor({ theirs: ["mine"] });

      breakAt(fault);

      expect(await zone.read()).toMatchObject({ kind: "stopped", why });
      expect(await zone.put(RULES)).toMatchObject({ kind: "stopped", why, done: NOTHING });
      expect(writes()).toBe(0);
    });

    it.each<readonly [Fault, Stop["kind"]]>([
      ["read-only", "denied"],
      ["refuses", "refused"],
    ])("stops at the first write: %s", async (fault, why) => {
      const { zone, names, breakAt } = await rigFor({ theirs: ["mine"] });

      breakAt(fault);

      const put = await zone.put(RULES);

      expect(whyOf(put)).toBe(why);
      expect(put).toMatchObject({ done: NOTHING });
      expect(names()).toEqual(["mine"]);
    });

    it("that loses an answer stops, and the next run does only what is left", async () => {
      const { zone, names, breakAt } = await rigFor({ theirs: ["mine"] });

      breakAt("lost-answer");

      expect(await zone.put(RULES)).toMatchObject({ why: { kind: "unknown", tryAgain: true } });
      expect(await zone.put(RULES)).toMatchObject({ kind: "put" });
      expect(names()).toEqual(["mine", ...REFS]);
    });

    it("that undoes a rule which was confirmed before is seen, and not called done", async () => {
      const { zone, breakAt } = await rigFor({});

      breakAt("undoes-first");

      expect(await zone.put(RULES)).toEqual({
        kind: "stopped",
        why: { kind: "not-kept", refs: [SCANNERS] },
        done: { ...NOTHING, added: [EMPTY_USER_AGENT, MACHINES] },
      });

      breakAt(undefined);

      expect(await zone.put(RULES)).toEqual({
        kind: "put",
        done: { ...NOTHING, changed: [SCANNERS] },
      });
    });

    it.each<readonly [Fault, Stop]>([
      ["moves-others", { kind: "others-changed" }],
      ["drops-ref", { kind: "not-kept", refs: [SCANNERS] }],
    ])("is seen right after the first write: %s", async (fault, why) => {
      const { zone, writes, breakAt } = await rigFor({ theirs: ["a", "b"] });

      breakAt(fault);

      expect(await zone.put(RULES)).toEqual({ kind: "stopped", why, done: NOTHING });
      expect(writes()).toBe(1);
    });
  });
};
