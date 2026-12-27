import { isDeepStrictEqual } from "node:util";

import { CloudflareFailure } from "../../deploy-api.ts";
import type { Changes, EdgeApp, EdgeRule, EdgeZone, Put, Stop } from "../../edge.ts";
import type { Held, HeldRule, Phase } from "./phase.ts";
import { refsOf } from "./rules.ts";

interface Write {
  readonly what: keyof Changes;
  readonly ref: string;
  // Undefined for one that goes.
  readonly rule: EdgeRule | undefined;
}

interface OnZone {
  readonly ours: ReadonlyArray<EdgeRule>;
  readonly edited: ReadonlyArray<string>;
}

type Look = { readonly held: Held; readonly room: number } | { readonly why: Stop };

const NOTHING: Changes = { added: [], changed: [], removed: [] };

type Refs = ReadonlySet<string>;

const isOurs = (refs: Refs, { ref }: HeldRule): boolean => ref !== undefined && refs.has(ref);

const othersIn = (refs: Refs, { rules }: Held) =>
  rules.flatMap((held) => (isOurs(refs, held) ? [] : [held.whole]));

const oursIn = (refs: Refs, { rules }: Held): OnZone => {
  const ours = rules.filter((held) => isOurs(refs, held));

  return {
    ours: ours.flatMap(({ rule }) => (rule === undefined ? [] : [rule])),
    edited: ours.flatMap(({ ref, rule }) => (rule === undefined && ref !== undefined ? [ref] : [])),
  };
};

// What has to change on the zone, so that it holds these rules.
export const changesTo = ({ ours, edited }: OnZone, rules: ReadonlyArray<EdgeRule>): Changes => {
  const there = new Set([...edited, ...ours.map(({ ref }) => ref)]);
  const wanted = new Set(rules.map(({ ref }) => ref));
  const isSame = (rule: EdgeRule) => ours.some((held) => isDeepStrictEqual(held, rule));

  const refsWhere = (isPart: (rule: EdgeRule) => boolean) =>
    rules.flatMap((rule) => (isPart(rule) ? [rule.ref] : []));

  return {
    added: refsWhere(({ ref }) => !there.has(ref)),
    changed: refsWhere((rule) => there.has(rule.ref) && !isSame(rule)),
    removed: [...there.difference(wanted)],
  };
};

const isIn = (hostname: string, zone: string): boolean =>
  `.${hostname.toLowerCase()}`.endsWith(`.${zone}`);

const reasonOf = ({ message, says }: CloudflareFailure): string =>
  says === "" ? message : `${message} ${says}`;

const stopOf = (failure: CloudflareFailure): Stop =>
  failure.kind === "denied"
    ? { kind: "denied" }
    : { kind: "unknown", reason: reasonOf(failure), tryAgain: failure.kind === "outage" };

const refusalOf = (failure: CloudflareFailure, { what, ref }: Write, isFull: boolean): Stop => {
  if (failure.kind !== "other") {
    return stopOf(failure);
  }

  return what === "added" && isFull
    ? { kind: "no-room", ref }
    : { kind: "refused", ref, reason: reasonOf(failure) };
};

// An error of another kind is a fault in this code, so it goes on.
const attempt = async <Answer>(step: Promise<Answer>): Promise<Answer | CloudflareFailure> => {
  try {
    return await step;
  } catch (error) {
    if (error instanceof CloudflareFailure) {
      return error;
    }

    throw error;
  }
};

// Undefined when the zone holds what was written, and every rule of a person is as it was.
const wrongAfter = (
  refs: Refs,
  before: Held,
  after: Held,
  { ref, rule }: Write,
): Stop | undefined => {
  const there = changesTo(oursIn(refs, after), rule === undefined ? [] : [rule]);

  const isKept =
    rule === undefined
      ? !there.removed.includes(ref)
      : there.added.length + there.changed.length === 0;

  const others = othersIn(refs, after);

  if (isDeepStrictEqual(others, othersIn(refs, before))) {
    return isKept ? undefined : { kind: "not-kept", refs: [ref] };
  }

  // Without its ref, our new rule looks like one of a person.
  return !isKept && isDeepStrictEqual(others.slice(0, -1), othersIn(refs, before))
    ? { kind: "not-kept", refs: [ref] }
    : { kind: "others-changed" };
};

// A later write can undo an earlier one. So the last look has to show every rule that was asked for.
const ending = (there: OnZone, rules: ReadonlyArray<EdgeRule>, done: Changes): Put => {
  const { added, changed, removed } = changesTo(there, rules);
  const refs = [...added, ...changed, ...removed];
  const kept = (some: ReadonlyArray<string>) => some.filter((ref) => !refs.includes(ref));

  return refs.length === 0
    ? { kind: "put", done }
    : {
        kind: "stopped",
        why: { kind: "not-kept", refs },
        done: {
          added: kept(done.added),
          changed: kept(done.changed),
          removed: kept(done.removed),
        },
      };
};

const send = (phase: Phase, held: Held, { ref, rule }: Write): Promise<void> => {
  const id = held.rules.find((each) => each.ref === ref)?.id;

  if (rule === undefined) {
    return id === undefined ? Promise.resolve() : phase.remove(held, id);
  }

  return id === undefined ? phase.add(held, rule) : phase.change(held, id, rule);
};

export const zoneOn = (phase: Phase, { name: app, domains }: EdgeApp): EdgeZone => {
  const refs = refsOf(app);

  // Asks for the zone first, so that nobody reads or writes the rules of another one.
  const ask = async (): Promise<Look> => {
    const zone = await phase.zone();

    if (zone === undefined) {
      return { why: { kind: "no-zone" } };
    }

    const { name, active, room = Number.POSITIVE_INFINITY } = zone;

    if (domains.length === 0 || !domains.every((hostname) => isIn(hostname, name))) {
      return { why: { kind: "wrong-zone", name } };
    }

    return active ? { held: await phase.read(), room } : { why: { kind: "not-active", name } };
  };

  const look = async (): Promise<Look> => {
    const found = await attempt(ask());

    return found instanceof CloudflareFailure ? { why: stopOf(found) } : found;
  };

  // One rule at a time, and a look at the zone after each.
  const run = async (
    { held, room }: Extract<Look, { held: Held }>,
    rules: ReadonlyArray<EdgeRule>,
    [next, ...left]: ReadonlyArray<Write>,
    done: Changes,
  ): Promise<Put> => {
    if (next === undefined) {
      return ending(oursIn(refs, held), rules, done);
    }

    const stop = (why: Stop): Put => ({ kind: "stopped", why, done });
    const sent = await attempt(send(phase, held, next));

    if (sent instanceof CloudflareFailure) {
      return stop(refusalOf(sent, next, held.rules.length >= room));
    }

    const after = await look();

    if ("why" in after) {
      return stop(after.why);
    }

    const wrong = wrongAfter(refs, held, after.held, next);

    return wrong === undefined
      ? run(after, rules, left, { ...done, [next.what]: [...done[next.what], next.ref] })
      : stop(wrong);
  };

  return {
    read: async () => {
      const found = await look();

      return "why" in found
        ? { kind: "stopped", why: found.why }
        : { kind: "read", ...oursIn(refs, found.held), others: othersIn(refs, found.held).length };
    },

    put: async (rules) => {
      const found = await look();

      if ("why" in found) {
        return { kind: "stopped", why: found.why, done: NOTHING };
      }

      const changes = changesTo(oursIn(refs, found.held), rules);

      // What goes makes room for what comes.
      const writes = (["removed", "changed", "added"] as const).flatMap((what) =>
        changes[what].map((ref) => ({ what, ref, rule: rules.find((rule) => rule.ref === ref) })),
      );

      return writes.length === 0 ? { kind: "same" } : run(found, rules, writes, NOTHING);
    },
  };
};
