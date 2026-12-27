// One rule at Cloudflare's edge, in front of the Worker.
export interface EdgeRule {
  // "skip-browser-check" turns off Browser Integrity Check where `when` holds, and nothing else.
  readonly kind: "block" | "challenge" | "skip-browser-check";
  // The name by which a rule on the zone is known as ours.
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
  | { readonly kind: "passes" }
  | { readonly kind: "blocked"; readonly by: string }
  | { readonly kind: "challenged"; readonly by: string }
  // Nobody can tell, because the reader does not know this word of the rule. Never taken as "passes".
  | { readonly kind: "not-read"; readonly by: string; readonly word: string };

export { edgeProblems, edgeRules } from "./edge/internal/rules.ts";

export { fateOf } from "./edge/internal/reader.ts";
