export interface EdgeApp {
  readonly name: string;
  readonly domains: ReadonlyArray<string>;
}

export interface EdgeRule {
  // "skip-browser-check" turns off Browser Integrity Check where `when` holds, and nothing else.
  readonly kind: "block" | "challenge" | "skip-browser-check";
  // More than one app can have rules on a zone. A rule is ours only when it has exactly one of our
  // refs.
  readonly ref: string;
  readonly does: string;
  readonly when: string;
}

export interface EdgeRequest {
  readonly host: string;
  readonly path: string;
  // Without the question mark.
  readonly query?: string;
  readonly userAgent?: string;
  readonly country?: string;
  readonly network?: number;
  readonly knownBot?: boolean;
}

export type Fate =
  | { readonly kind: "passes"; readonly browserCheck: boolean }
  | { readonly kind: "blocked"; readonly by: string }
  | { readonly kind: "challenged"; readonly by: string }
  // The reader does not know this word of the rule. Never taken as "passes".
  | { readonly kind: "not-read"; readonly by: string; readonly word: string };

export interface Changes {
  readonly added: ReadonlyArray<string>;
  readonly changed: ReadonlyArray<string>;
  readonly removed: ReadonlyArray<string>;
}

interface Refusal {
  readonly ref: string;
  readonly reason: string;
}

export type Stop =
  | { readonly kind: "no-zone" }
  | { readonly kind: "wrong-zone"; readonly name: string }
  | { readonly kind: "not-active"; readonly name: string }
  // It says nothing about what is there.
  | { readonly kind: "denied" }
  | { readonly kind: "unknown"; readonly reason: string; readonly tryAgain: boolean }
  // `needed` counts every rule that the zone would hold, also the ones of other people.
  | {
      readonly kind: "no-room";
      readonly needed: number;
      readonly room: number;
      // Only when Cloudflare refused a write first. The rule can be wrong too.
      readonly refused?: Refusal;
    }
  | ({ readonly kind: "refused" } & Refusal)
  // Cloudflare said yes, and the zone does not hold these as they were asked for.
  | { readonly kind: "not-kept"; readonly refs: ReadonlyArray<string> }
  | { readonly kind: "others-changed" };

type Found =
  | {
      readonly kind: "read";
      readonly ours: ReadonlyArray<EdgeRule>;
      // Ours too, but off, or with an action that none of ours has.
      readonly edited: ReadonlyArray<string>;
      readonly others: number;
      // Infinity when the repo does not know the limit of the plan.
      readonly room: number;
    }
  | { readonly kind: "stopped"; readonly why: Stop };

export type Put =
  | { readonly kind: "same" }
  | { readonly kind: "put"; readonly done: Changes }
  // What was done before stays.
  | { readonly kind: "stopped"; readonly why: Stop; readonly done: Changes };

export interface EdgeZone {
  readonly read: () => Promise<Found>;
  // No other rule of ours stays.
  readonly put: (rules: ReadonlyArray<EdgeRule>) => Promise<Put>;
}

export { edgeProblems, edgeRules } from "./edge/internal/rules.ts";

export { fateOf } from "./edge/internal/reader.ts";

export { changesTo, noRoomFor } from "./edge/internal/zone.ts";

export { liveZone } from "./edge/internal/live.ts";
