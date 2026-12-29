import type { Schema } from "effect";

import type { EdgeRule } from "../../edge.ts";

export interface HeldRule {
  readonly id: string;
  readonly ref: string | undefined;
  // Undefined for a rule that is off, or that does what none of ours can do.
  readonly rule: EdgeRule | undefined;
  readonly whole: Schema.Json;
}

export interface Held {
  // Undefined for a zone that never had a rule.
  readonly ruleset: string | undefined;
  readonly rules: ReadonlyArray<HeldRule>;
}

interface Zone {
  readonly name: string;
  readonly active: boolean;
  // Undefined when it is not known.
  readonly room: number | undefined;
}

// Throws only a CloudflareFailure. A write touches one rule, never the whole list.
export interface Phase {
  readonly zone: () => Promise<Zone | undefined>;
  readonly read: () => Promise<Held>;
  // Behind every other rule.
  readonly add: (held: Held, rule: EdgeRule) => Promise<void>;
  readonly change: (held: Held, id: string, rule: EdgeRule) => Promise<void>;
  readonly remove: (held: Held, id: string) => Promise<void>;
}
