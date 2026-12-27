import type { Schema } from "effect";

import type { EdgeRule } from "../../edge.ts";

export interface HeldRule {
  readonly id: string;
  readonly ref: string | undefined;
  // Undefined for a rule that is off, or that does what none of ours can do.
  readonly rule: EdgeRule | undefined;
  // All that Cloudflare says about it, to see whether anything changed.
  readonly whole: Schema.Json;
}

export interface Held {
  // Undefined for a zone that never had a rule.
  readonly ruleset: string | undefined;
  // In the order in which they run.
  readonly rules: ReadonlyArray<HeldRule>;
}

interface Zone {
  readonly name: string;
  readonly active: boolean;
  // The most rules that its plan takes, when that is known.
  readonly room: number | undefined;
}

// What an edge zone asks of Cloudflare. Private to it: live.ts talks to Cloudflare, and memory.ts holds
// a zone for tests. Throws only a CloudflareFailure. A write touches one rule, never the whole list.
export interface Phase {
  // Undefined when Cloudflare knows no such zone.
  readonly zone: () => Promise<Zone | undefined>;
  readonly read: () => Promise<Held>;
  // Puts it behind every other rule.
  readonly add: (held: Held, rule: EdgeRule) => Promise<void>;
  readonly change: (held: Held, id: string, rule: EdgeRule) => Promise<void>;
  readonly remove: (held: Held, id: string) => Promise<void>;
}
