import type { DeployTarget, Plan, Released, RolledBack, Step, Values } from "../../deploy.ts";
import { PLAN_NOT_CHECKED } from "../deploy-account.ts";
import { tell } from "../deploy-api.ts";
import { hidden } from "../hide.ts";
import type { Cloud } from "./cloud.ts";

interface App {
  // Of the Worker, and of what it needs.
  readonly name: string;
  // What is wrong before anybody asks Cloudflare.
  readonly problems: (values: Values) => ReadonlyArray<string>;
  // The names of the values that no text may show.
  readonly secrets: ReadonlyArray<string>;
}

type Provision = Extract<Step, { kind: "provision" }>;

type Migrate = Extract<Step, { kind: "migrate" }>;

type Tried<Answer> =
  | { readonly ok: true; readonly answer: Answer }
  | { readonly ok: false; readonly reason: string };

const SHIP: Step = { kind: "ship" };

const NO_ROLLBACK: RolledBack = {
  kind: "failed",
  reason: "No command rolls back yet. The steps are under Roll back in docs/deploy.md.",
};

const NOT_ASKED = tell(
  `${PLAN_NOT_CHECKED} The deploy asks about the account and the hostname once the other problems are gone.`,
);

const look = async (cloud: Cloud, app: App, values: Values) => {
  const database = await cloud.findDatabase(values);
  const { missing, canMake, migrateTo, problems: found, notes } = database;
  const problems = [...app.problems(values), ...found];

  // Only for finished settings and a token: before that, there is no account and no hostname to ask about.
  const account = problems.length === 0 ? await cloud.findAccount(values) : NOT_ASKED;

  const provision: Provision | undefined =
    missing !== undefined && canMake
      ? { kind: "provision", what: missing.what, name: app.name }
      : undefined;

  const migrate: Migrate | undefined =
    migrateTo === undefined ? undefined : { kind: "migrate", upTo: migrateTo };

  const hide = (text: string) => hidden(text, app.secrets, values);
  const byHand = missing === undefined || canMake ? undefined : missing;
  const fixes = byHand === undefined ? [] : [hide(byHand.fix)];
  const blockers = [...problems, ...account.problems].map(hide);

  const plan: Plan = {
    problems: [
      ...blockers,
      ...(byHand === undefined ? [] : [`Not made yet: ${byHand.what}, for ${app.name}.`]),
    ],
    notes: [...fixes, ...[...notes, ...account.notes].map(hide)],
    steps: [provision, migrate, SHIP].filter((step) => step !== undefined),
  };

  // What stops a release. With nothing else wrong, that is the sentence that says how to make it by hand.
  return { plan, provision, migrate, problems: blockers.length > 0 ? blockers : fixes };
};

// The IDs of the versions that answer visitors, or undefined when nobody can tell.
const readLive = async (cloud: Cloud, values: Values): Promise<ReadonlySet<string> | undefined> => {
  try {
    const versions = await cloud.versions(values);

    return new Set(versions.flatMap(({ id, live }) => (live ? [id] : [])));
  } catch {
    return undefined;
  }
};

export const targetOn = (cloud: Cloud, app: App): DeployTarget => {
  const attempt = async <Answer>(step: Promise<Answer>, values: Values): Promise<Tried<Answer>> => {
    try {
      return { ok: true, answer: await step };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Unknown error.";

      return { ok: false, reason: hidden(reason, app.secrets, values) };
    }
  };

  // A release is one commit, and this one does not hold the new ID. So the run ends here also when all
  // went well, and the next step is the one that it could not do.
  const make = async (at: Provision, next: Step, values: Values): Promise<Released> => {
    const made = await attempt(cloud.make(app.name, values), values);

    return made.ok
      ? {
          kind: "failed",
          at: next,
          done: [at],
          reason: hidden(made.answer, app.secrets, values),
        }
      : { kind: "failed", at, done: [], reason: made.reason };
  };

  const ship = async (
    commit: string,
    values: Values,
    done: ReadonlyArray<Step>,
    // Who answered right before the upload.
    before: ReadonlySet<string> | undefined,
  ): Promise<Released> => {
    const shipped = await attempt(cloud.ship(commit, values), values);

    if (shipped.ok) {
      return { kind: "released", done: [...done, SHIP] };
    }

    // `cf deploy` puts the version in front of visitors first, and then sets the domain and the cron. So
    // a failure alone does not say who answers, and the commit does not either: two versions can have
    // the same one, or none. Only the same IDs as before prove that nothing changed.
    const after = await readLive(cloud, values);

    return before !== undefined && after?.symmetricDifference(before).size === 0
      ? { kind: "failed", at: SHIP, done, reason: shipped.reason }
      : { kind: "uncertain", done };
  };

  return {
    plan: async (values) => (await look(cloud, app, values)).plan,

    release: async (commit, values, runner) => {
      const { provision, migrate, problems } = await look(cloud, app, values);

      if (problems.length > 0) {
        return { kind: "not-ready", problems };
      }

      if (provision !== undefined) {
        return runner === "pipeline"
          ? { kind: "needs-a-person", steps: [provision] }
          : make(provision, migrate ?? SHIP, values);
      }

      if (migrate === undefined) {
        return ship(commit, values, [], await readLive(cloud, values));
      }

      const migrated = await attempt(cloud.migrate(values), values);

      return migrated.ok
        ? ship(commit, values, [migrate], await readLive(cloud, values))
        : { kind: "failed", at: migrate, done: [], reason: migrated.reason };
    },

    rollBack: () => Promise.resolve(NO_ROLLBACK),
  };
};
