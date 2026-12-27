// only: cloudflare
// What differs between hosts when a release goes out. package.json picks one, for
// `#hosting/deploy-target`. Scripts call it. Code in src/ never does.
//
// A release needs a build of its commit first. `vp run deploy` makes one.

// Who runs the command. A person may make things that cost money. The pipeline never does.
export type Runner = "person" | "pipeline";

// The secrets and variables of the command, by name. No text that comes back holds a secret.
export type Values = Readonly<Record<string, string | undefined>>;

// One thing that a release does.
export type Step =
  // Makes a thing that the app cannot run without, and that is not there yet.
  | { readonly kind: "provision"; readonly what: string; readonly name: string }
  // Applies every migration file up to this one, oldest first. With nothing new, it changes nothing.
  | { readonly kind: "migrate"; readonly upTo: string }
  // Puts the build in front of visitors.
  | { readonly kind: "ship" };

export interface Plan {
  // What a person must fix first, one plain sentence each.
  readonly problems: ReadonlyArray<string>;
  // What the host cannot check or do, and leaves to a person.
  readonly notes: ReadonlyArray<string>;
  // What a release would do, in its order: provision, then migrate, then ship.
  readonly steps: ReadonlyArray<Step>;
}

export type Released =
  | { readonly kind: "released"; readonly done: ReadonlyArray<Step> }
  // It made what was missing, and stopped before the migrations and the build. A person must save what
  // it made first, such as an ID in a commit. `next` says how.
  | { readonly kind: "made"; readonly done: ReadonlyArray<Step>; readonly next: string }
  // A person must fix these first. Nothing changed.
  | { readonly kind: "not-ready"; readonly problems: ReadonlyArray<string> }
  // The pipeline met steps that only a person may run. Nothing changed.
  | { readonly kind: "needs-a-person"; readonly steps: ReadonlyArray<Step> }
  // A step failed. The steps before it stay done, none after it ran, and the old release still
  // answers visitors.
  | {
      readonly kind: "failed";
      readonly at: Step;
      readonly done: ReadonlyArray<Step>;
      readonly reason: string;
    }
  // The ship step began and did not end well, and nothing proves that the old release still answers
  // visitors. `deploy:verify` decides.
  | { readonly kind: "uncertain"; readonly done: ReadonlyArray<Step> };

export type RolledBack =
  | { readonly kind: "rolled-back"; readonly commit: string }
  // The host no longer has the build of this commit.
  | { readonly kind: "no-such-release" }
  // The database has a migration that this commit does not know, and the host will not risk it.
  | { readonly kind: "schema-is-newer"; readonly newest: string }
  | { readonly kind: "failed"; readonly reason: string };

export interface DeployTarget {
  // Reads only. With no account it still lists every problem that it can see.
  readonly plan: (values: Values) => Promise<Plan>;
  // Plans again, runs the steps in their order and stops at the first that fails. It never removes a
  // thing and never undoes a migration, so a second run is safe.
  readonly release: (commit: string, values: Values, runner: Runner) => Promise<Released>;
  // Puts an older commit back in front of visitors. It changes no data, no schema and no thing.
  readonly rollBack: (commit: string, values: Values) => Promise<RolledBack>;
}
// end
