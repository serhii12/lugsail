// The Worker of an app: its name, and the hostnames that it answers.
export interface EdgeApp {
  readonly name: string;
  readonly domains: ReadonlyArray<string>;
}

// One rule at Cloudflare's edge, in front of the Worker.
export interface EdgeRule {
  // "skip-browser-check" turns off Browser Integrity Check where `when` holds, and nothing else.
  readonly kind: "block" | "challenge" | "skip-browser-check";
  // Holds the name of the app, because more than one app can have rules on a zone. A rule on the zone is
  // ours only when it has exactly one of our refs.
  readonly ref: string;
  // What a person reads in the dashboard.
  readonly does: string;
  // An expression in the Rules language of Cloudflare.
  readonly when: string;
}

export interface EdgeRequest {
  readonly host: string;
  readonly path: string;
  // Without the question mark.
  readonly query?: string;
  readonly userAgent?: string;
  // Two letters, such as DE.
  readonly country?: string;
  // The number of the network that the caller is in.
  readonly network?: number;
  // A bot that Cloudflare knows as a good one.
  readonly knownBot?: boolean;
}

export type Fate =
  // `browserCheck` is false when a rule turns off Browser Integrity Check for it.
  | { readonly kind: "passes"; readonly browserCheck: boolean }
  | { readonly kind: "blocked"; readonly by: string }
  | { readonly kind: "challenged"; readonly by: string }
  // Nobody can tell, because the reader does not know this word of the rule. Never taken as "passes".
  | { readonly kind: "not-read"; readonly by: string; readonly word: string };

// Which rules, by their ref.
export interface Changes {
  readonly added: ReadonlyArray<string>;
  readonly changed: ReadonlyArray<string>;
  readonly removed: ReadonlyArray<string>;
}

// Why nothing more was done.
export type Stop =
  | { readonly kind: "no-zone" }
  // A production hostname is not in this zone.
  | { readonly kind: "wrong-zone"; readonly name: string }
  | { readonly kind: "not-active"; readonly name: string }
  // The token may not do this. It says nothing about what is there.
  | { readonly kind: "denied" }
  // No usable answer. `tryAgain` is a fault that can be over in a minute.
  | { readonly kind: "unknown"; readonly reason: string; readonly tryAgain: boolean }
  // The plan of the zone takes no more rules.
  | { readonly kind: "no-room"; readonly ref: string }
  | { readonly kind: "refused"; readonly ref: string; readonly reason: string }
  // Cloudflare said yes, and the zone does not hold these as they were asked for.
  | { readonly kind: "not-kept"; readonly refs: ReadonlyArray<string> }
  // The rules of a person are not as they were before the write.
  | { readonly kind: "others-changed" };

type Found =
  | {
      readonly kind: "read";
      readonly ours: ReadonlyArray<EdgeRule>;
      // Ours too, but off, or with an action that none of ours has.
      readonly edited: ReadonlyArray<string>;
      // How many rules are not ours. Nothing here changes them.
      readonly others: number;
    }
  | { readonly kind: "stopped"; readonly why: Stop };

export type Put =
  | { readonly kind: "same" }
  | { readonly kind: "put"; readonly done: Changes }
  // What was done before stays. A second run does only what is left.
  | { readonly kind: "stopped"; readonly why: Stop; readonly done: Changes };

// The zone of the app at Cloudflare.
export interface EdgeZone {
  readonly read: () => Promise<Found>;
  // Makes the zone hold these rules, and no other rule of ours.
  readonly put: (rules: ReadonlyArray<EdgeRule>) => Promise<Put>;
}

export { edgeProblems, edgeRules } from "./edge/internal/rules.ts";

export { fateOf } from "./edge/internal/reader.ts";

export { changesTo } from "./edge/internal/zone.ts";

export { liveZone } from "./edge/internal/live.ts";
