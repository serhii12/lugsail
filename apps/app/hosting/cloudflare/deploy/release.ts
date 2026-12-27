import type { DeployTarget, Plan, Released, RolledBack, Step, Values } from "../../deploy.ts";
import { hidden } from "../hide.ts";
import { judgePlan } from "./account-plan.ts";
import type { Findings, Cloud } from "./cloud.ts";

interface App {
  // Of the Worker, and of what it needs.
  readonly name: string;
  // What is wrong before anybody asks Cloudflare.
  readonly problems: (values: Values) => ReadonlyArray<string>;
  // Whether the Worker sets limits, which need Workers Paid.
  readonly hasLimits: boolean;
  // The names of the values that no text may show.
  readonly secrets: ReadonlyArray<string>;
}

type Migrate = Extract<Step, { kind: "migrate" }>;

const SHIP: Step = { kind: "ship" };

const NO_ROLLBACK: RolledBack = {
  kind: "failed",
  reason: "No command rolls back yet. The steps are under Roll back in docs/deploy.md.",
};

const NOTHING: Findings = { problems: [], notes: [] };

const look = async (cloud: Cloud, app: App, values: Values) => {
  const [{ missing, migrateTo, problems: found, notes }, accountPlan] = await Promise.all([
    cloud.findDatabase(values),
    cloud.findPlan(values),
  ]);

  const paid = app.hasLimits ? judgePlan(accountPlan) : NOTHING;
  const problems = [...app.problems(values), ...found, ...paid.problems];

  // Only for finished settings: before that, there is no address to ask about.
  const address = problems.length === 0 ? await cloud.findAddress(values) : NOTHING;

  const provision: ReadonlyArray<Step> =
    missing === undefined ? [] : [{ kind: "provision", what: missing.what, name: app.name }];

  const migrate: Migrate | undefined =
    migrateTo === undefined ? undefined : { kind: "migrate", upTo: migrateTo };

  const hide = (text: string) => hidden(text, app.secrets, values);
  const fixes = missing === undefined ? [] : [hide(missing.fix)];

  const plan: Plan = {
    problems: [...problems, ...address.problems].map(hide),
    notes: [...fixes, ...[...notes, ...address.notes, ...paid.notes].map(hide)],
    steps: [...provision, ...(migrate === undefined ? [] : [migrate]), SHIP],
  };

  return { plan, provision, fixes, migrate };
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
  // Undefined when it went well, or the reason why not.
  const attempt = async (step: Promise<void>, values: Values): Promise<string | undefined> => {
    try {
      await step;

      return undefined;
    } catch (error) {
      return hidden(error instanceof Error ? error.message : "Unknown error.", app.secrets, values);
    }
  };

  const ship = async (
    commit: string,
    values: Values,
    done: ReadonlyArray<Step>,
    // Who answered right before the upload.
    before: ReadonlySet<string> | undefined,
  ): Promise<Released> => {
    const reason = await attempt(cloud.ship(commit, values), values);

    if (reason === undefined) {
      return { kind: "released", done: [...done, SHIP] };
    }

    // `cf deploy` puts the version in front of visitors first, and then sets the domain and the cron. So
    // a failure alone does not say who answers, and the commit does not either: two versions can have
    // the same one, or none. Only the same IDs as before prove that nothing changed.
    const after = await readLive(cloud, values);

    return before !== undefined && after?.symmetricDifference(before).size === 0
      ? { kind: "failed", at: SHIP, done, reason }
      : { kind: "uncertain", done };
  };

  return {
    plan: async (values) => (await look(cloud, app, values)).plan,

    release: async (commit, values, runner) => {
      const { plan, provision, fixes, migrate } = await look(cloud, app, values);

      if (plan.problems.length > 0) {
        return { kind: "not-ready", problems: plan.problems };
      }

      // Nothing is made here yet, also not for a person: they get the sentence that says how.
      if (provision.length > 0) {
        return runner === "pipeline"
          ? { kind: "needs-a-person", steps: provision }
          : { kind: "not-ready", problems: fixes };
      }

      if (migrate === undefined) {
        return ship(commit, values, [], await readLive(cloud, values));
      }

      const reason = await attempt(cloud.migrate(values), values);

      return reason === undefined
        ? ship(commit, values, [migrate], await readLive(cloud, values))
        : { kind: "failed", at: migrate, done: [], reason };
    },

    rollBack: () => Promise.resolve(NO_ROLLBACK),
  };
};
