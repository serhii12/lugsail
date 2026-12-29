// only: cloudflare
// A person may make things that cost money. The pipeline never does.
export type Runner = "person" | "pipeline";

// No text that comes back holds a secret.
export type Values = Readonly<Record<string, string | undefined>>;

export type Step =
  | { readonly kind: "provision"; readonly what: string; readonly name: string }
  | { readonly kind: "migrate"; readonly upTo: string }
  | { readonly kind: "ship" };

export interface Plan {
  readonly problems: ReadonlyArray<string>;
  readonly notes: ReadonlyArray<string>;
  // In its order: provision, then migrate, then ship.
  readonly steps: ReadonlyArray<Step>;
}

export type Released =
  | { readonly kind: "released"; readonly done: ReadonlyArray<Step> }
  // It stopped before the migrations and the build. A person must save what it made first, such as
  // an ID in a commit.
  | { readonly kind: "made"; readonly done: ReadonlyArray<Step>; readonly next: string }
  // Nothing changed.
  | { readonly kind: "not-ready"; readonly problems: ReadonlyArray<string> }
  // Nothing changed.
  | { readonly kind: "needs-a-person"; readonly steps: ReadonlyArray<Step> }
  // The steps before it stay done, none after it ran, and the old release still answers visitors.
  | {
      readonly kind: "failed";
      readonly at: Step;
      readonly done: ReadonlyArray<Step>;
      readonly reason: string;
    }
  // Nothing proves that the old release still answers visitors. `deploy:verify` decides.
  | { readonly kind: "uncertain"; readonly done: ReadonlyArray<Step> };

export type RolledBack =
  | { readonly kind: "rolled-back"; readonly commit: string }
  | { readonly kind: "no-such-release" }
  // The host will not risk a migration that this commit does not know.
  | { readonly kind: "schema-is-newer"; readonly newest: string }
  | { readonly kind: "failed"; readonly reason: string };

export interface DeployTarget {
  // Reads only. With no account it still lists every problem that it can see.
  readonly plan: (values: Values) => Promise<Plan>;
  // Plans again. It never removes a thing and never undoes a migration, so a second run is safe.
  readonly release: (commit: string, values: Values, runner: Runner) => Promise<Released>;
  // It changes no data and no schema.
  readonly rollBack: (commit: string, values: Values) => Promise<RolledBack>;
}
// end
