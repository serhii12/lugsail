import { Predicate } from "effect";

import { CloudflareFailure } from "../../deploy-api.ts";
import type { EdgeRule } from "../../edge.ts";
import type { HeldRule, Phase } from "./phase.ts";

export type Fault =
  // The token may read nothing.
  | "denied"
  // The token may read, and not write.
  | "read-only"
  | "outage"
  // An answer that nobody can read.
  | "garbage"
  // The next write happens, and its answer gets lost.
  | "lost-answer"
  // Cloudflare does not take the text of a rule.
  | "refuses"
  // Cloudflare drops the ref of a new rule.
  | "drops-ref"
  // A write turns the order of the rules around.
  | "moves-others"
  // The write that makes the third rule turns the first one off.
  | "undoes-first";

export interface Start {
  readonly name?: string;
  readonly active?: boolean;
  // False for an ID that Cloudflare does not know.
  readonly exists?: boolean;
  // A paid plan has room for more than one app.
  readonly paid?: boolean;
  // The rules that a person made, in their order. A name alone is a rule like none of ours.
  readonly theirs?: ReadonlyArray<string | EdgeRule>;
}

// What a test sees of a zone, and does to it.
export interface Bench {
  // Every rule in its order, by its ref, or by its name for one of a person.
  readonly names: () => ReadonlyArray<string>;
  // The same rules, with all that they hold.
  readonly texts: () => ReadonlyArray<string>;
  readonly writes: () => number;
  // Undefined repairs it.
  readonly breakAt: (fault: Fault | undefined) => void;
  // What a person does to a rule of ours in the dashboard.
  readonly turnOff: (ref: string) => void;
  readonly rewrite: (ref: string) => void;
}

const FREE_ROOM = 5;

const PAID_ROOM = 20;

const LONGEST = 4_096;

const FAILURES = {
  denied: new CloudflareFailure("Cloudflare answered HTTP 403.", "denied"),
  outage: new CloudflareFailure("Cloudflare gave no answer.", "outage"),
  garbage: new CloudflareFailure("The answer of Cloudflare could not be read.", "other"),
} as const;

const refused = (says: string) =>
  new CloudflareFailure("Cloudflare answered HTTP 400.", "other", { status: 400, says });

const answer = (fault: Fault | undefined): void => {
  if (fault === "denied" || fault === "outage" || fault === "garbage") {
    throw FAILURES[fault];
  }
};

// Throws what Cloudflare would say to this list of rules in place of the one before.
const accept = (fault: Fault | undefined, room: number, wanted: ReadonlyArray<HeldRule>) => {
  answer(fault);

  if (fault === "read-only") {
    throw FAILURES.denied;
  }

  if (fault === "refuses" || wanted.some(({ rule }) => (rule?.when.length ?? 0) > LONGEST)) {
    throw refused("The expression is not valid.");
  }

  if (wanted.length > room) {
    throw refused("Too many rules.");
  }
};

const ofPerson = (made: string | EdgeRule): HeldRule =>
  Predicate.isString(made)
    ? { id: made, ref: undefined, rule: undefined, whole: { description: made } }
    : { id: `id-${made.ref}`, ref: made.ref, rule: made, whole: { ...made } };

// A Free zone in memory, for tests.
export const memoryPhase = ({
  name = "example.com",
  active = true,
  exists = true,
  paid = false,
  theirs = [],
}: Start): Phase & Bench => {
  let rules: ReadonlyArray<HeldRule> = theirs.map(ofPerson);

  let fault: Fault | undefined;
  let writes = 0;

  const heldAs = (id: string, rule: EdgeRule): HeldRule => ({
    id,
    ref: fault === "drops-ref" ? undefined : rule.ref,
    rule,
    whole: { ref: rule.ref, when: rule.when },
  });

  const write = async (wanted: ReadonlyArray<HeldRule>): Promise<void> => {
    accept(fault, Math.max(paid ? PAID_ROOM : FREE_ROOM, rules.length), wanted);
    writes += 1;
    rules = fault === "moves-others" ? wanted.toReversed() : wanted;

    if (fault === "undoes-first" && rules.length === 3) {
      rules = rules.map((held, index) => (index === 0 ? { ...held, rule: undefined } : held));
    }

    if (fault === "lost-answer") {
      fault = undefined;

      throw FAILURES.outage;
    }
  };

  const edit = (ref: string, change: (rule: EdgeRule | undefined) => EdgeRule | undefined) => {
    rules = rules.map((held) =>
      held.ref === ref ? { id: held.id, ref, whole: held.whole, rule: change(held.rule) } : held,
    );
  };

  return {
    names: () => rules.map(({ id, ref }) => ref ?? id),
    texts: () => rules.map(({ ref, whole }) => JSON.stringify([ref, whole])),
    writes: () => writes,
    breakAt: (next) => {
      fault = next;
    },
    turnOff: (ref) => {
      edit(ref, () => undefined);
    },
    rewrite: (ref) => {
      edit(ref, (rule) => rule && { ...rule, when: "ssl" });
    },

    zone: async () => {
      answer(fault);

      return exists ? { name, active, room: paid ? undefined : FREE_ROOM } : undefined;
    },
    read: async () => {
      answer(fault);

      return { ruleset: rules.length === 0 ? undefined : "ruleset", rules };
    },
    add: (_held, rule) => write([...rules, heldAs(`id-${rule.ref}`, rule)]),
    change: (_held, id, rule) =>
      write(rules.map((held) => (held.id === id ? heldAs(id, rule) : held))),
    remove: (_held, id) => write(rules.filter((held) => held.id !== id)),
  };
};
