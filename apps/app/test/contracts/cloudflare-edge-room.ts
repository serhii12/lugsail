import { describe, expect, it } from "vite-plus/test";

import { edgeRules } from "../../hosting/cloudflare/edge.ts";
import {
  APP,
  COUNTRIES,
  EMPTY_USER_AGENT,
  like,
  NOTHING,
  OFF,
  REFS,
  type RigWith,
  RULES,
  SCANNERS,
  type Start,
  WITH_COUNTRIES,
} from "./cloudflare-edge-zone.ts";

const WITH_NETWORKS = edgeRules(APP, { ...OFF, challengeNetworks: [64_496] });

const NETWORKS = WITH_NETWORKS[3]?.ref ?? "";

const refusedFor = (ref: string, says: string) => ({
  ref,
  reason: expect.stringContaining(says),
});

export const edgeRoomContract = (kind: string, rigWith: RigWith): void => {
  const rigFor = async (start: Start) => {
    const { zoneOf, ...bench } = await rigWith(start);

    return { ...bench, zone: zoneOf(APP) };
  };

  describe(`the rules and the room of the plan, on ${kind}`, () => {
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

    it("stop before the first write when one goes and the others still do not fit", async () => {
      const { zone, texts, writes } = await rigFor({
        theirs: ["a", "b", "c", like(COUNTRIES, {})],
      });

      const before = texts();

      expect(await zone.put(WITH_NETWORKS)).toEqual({
        kind: "stopped",
        why: { kind: "no-room", needed: 7, room: 5 },
        done: NOTHING,
      });
      expect(writes()).toBe(0);
      expect(texts()).toEqual(before);
    });

    it("can change and go on a zone that stays over the limit of its plan", async () => {
      const theirs = ["a", "b", "c", "d", "e", "f"];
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
  });

  describe(`a zone that someone else fills after the look, on ${kind}`, () => {
    it("stops the first write", async () => {
      const { zone, names, writes, breakAt } = await rigFor({ theirs: ["mine"] });

      breakAt("fills-up");

      expect(await zone.put(RULES)).toEqual({
        kind: "stopped",
        why: {
          kind: "no-room",
          needed: 8,
          room: 5,
          refused: refusedFor(SCANNERS, "too many rules"),
        },
        done: NOTHING,
      });
      expect(names()).toEqual(["mine", "late-1", "late-2", "late-3", "late-4"]);
      expect(writes()).toBe(0);
    });

    it("keeps the rules of the other one when it had none before", async () => {
      const { zone, names, writes, breakAt } = await rigFor({});

      breakAt("fills-up");

      expect(await zone.put(RULES)).toMatchObject({
        why: { kind: "no-room", needed: 8, room: 5 },
        done: NOTHING,
      });
      expect(names()).toEqual(["late-1", "late-2", "late-3", "late-4", "late-5"]);
      expect(writes()).toBe(0);
    });

    it("has the room of its own plan", async () => {
      const { zone, names, breakAt } = await rigFor({ paid: true, theirs: ["mine"] });

      breakAt("fills-up");

      expect(await zone.put(RULES)).toEqual({
        kind: "stopped",
        why: { kind: "refused", ...refusedFor(SCANNERS, "too many rules") },
        done: NOTHING,
      });
      expect(names()).toHaveLength(20);
    });

    it("stops a later write, and says what was done before", async () => {
      const { zone, names, breakAt } = await rigFor({ theirs: ["mine"] });

      breakAt("fills-up-later");

      expect(await zone.put(RULES)).toMatchObject({
        why: { kind: "no-room", needed: 7, room: 5, refused: { ref: EMPTY_USER_AGENT } },
        done: { ...NOTHING, added: [SCANNERS] },
      });
      expect(names()).toEqual(["mine", SCANNERS, "late-1", "late-2", "late-3"]);
    });

    it("does not hide that a rule is not valid", async () => {
      const { zone, breakAt } = await rigFor({ theirs: ["mine"] });

      breakAt("fills-up-and-refuses");

      expect(await zone.put(RULES)).toMatchObject({
        why: { kind: "no-room", refused: refusedFor(SCANNERS, "not valid") },
        done: NOTHING,
      });
    });

    it.each([
      ["change", SCANNERS],
      ["removal", COUNTRIES],
    ])("is not the reason for a refused %s", async (_what, ref) => {
      const { zone, breakAt } = await rigFor({ theirs: [like(ref, {})] });

      breakAt("fills-up-and-refuses");

      expect(await zone.put(RULES)).toEqual({
        kind: "stopped",
        why: { kind: "refused", ...refusedFor(ref, "not valid") },
        done: NOTHING,
      });
    });

    it("cannot be counted in an outage, so the refusal is what is said", async () => {
      const { zone, breakAt } = await rigFor({ theirs: ["mine"] });

      breakAt("refuses-then-outage");

      expect(await zone.put(RULES)).toEqual({
        kind: "stopped",
        why: { kind: "refused", ...refusedFor(SCANNERS, "not valid") },
        done: NOTHING,
      });
    });
  });
};
