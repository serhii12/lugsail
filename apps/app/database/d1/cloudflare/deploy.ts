import { askCf, canAsk, runCf } from "../../../hosting/cloudflare/cf.ts";
import type { Values } from "../../../hosting/deploy.ts";
import type { DatabaseDeploy, DatabaseState } from "../../cloudflare.ts";
import { runProblems } from "../../migration-order.ts";
import { migrationFiles, MIGRATIONS_DIR, newestMigration } from "../migrations.ts";
import {
  appliedMigrations,
  databaseProblems,
  idProblems,
  missingDatabase,
  missingMigrations,
  restorePoint,
} from "./deploy-checks.ts";
import { maker } from "./make.ts";
import { operatorOn } from "./operator.ts";
import { SECRETS } from "./secrets.ts";

// Throws on a file that `cf` would leave out in silence.
const fileNames = (): ReadonlyArray<string> => migrationFiles().map(({ name }) => name);

type AskCf = typeof askCf;

type RunCf = typeof runCf;

// Fails when nobody can tell what ran, and has a problem when it was not what this commit holds.
const readHistory = async (id: string, values: Values, ask: AskCf) => {
  const files = fileNames();
  const applied = await appliedMigrations(id, values, [], ask);

  return {
    problems: runProblems(applied, files).map(
      (problem) => `In the production database: ${problem}`,
    ),
    isDone: files.every((name) => applied.includes(name)),
  };
};

const stateOf = async (id: string, values: Values, ask: AskCf): Promise<DatabaseState> => {
  const unread = { notes: [], migrateTo: newestMigration() };
  const problems = await databaseProblems(id, values, ask);

  if (problems.length > 0) {
    return { ...unread, problems };
  }

  try {
    const history = await readHistory(id, values, ask);

    return {
      problems: history.problems,
      notes: [],
      migrateTo: history.isDone ? undefined : unread.migrateTo,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "The list of migrations is unknown.";

    return { ...unread, problems: [`${reason} Give the API token D1 Write, and try again.`] };
  }
};

// After a failure, a person has to know how far it came.
const whatIsMissing = async (id: string, values: Values, ask: AskCf): Promise<string> => {
  try {
    const missing = await missingMigrations(id, fileNames(), [], { values, ask });

    return missing.length === 0
      ? "The database has all of them."
      : `The database does not have these migrations: ${missing.join(", ")}.`;
  } catch {
    return "Nobody can tell which of them ran.";
  }
};

export const deployOf = (
  id: string,
  { ask = askCf, run = runCf }: { readonly ask?: AskCf; readonly run?: RunCf } = {},
): DatabaseDeploy => ({
  missing: missingDatabase(id),

  maker,

  secrets: SECRETS.shell,

  check: async (values) => {
    const migrateTo = newestMigration();

    if (missingDatabase(id) !== undefined) {
      return { problems: [], notes: [], migrateTo };
    }

    const problems = idProblems(id);

    if (problems.length > 0) {
      return { problems, notes: [], migrateTo };
    }

    return canAsk(values)
      ? stateOf(id, values, ask)
      : {
          problems: [],
          notes: [
            "Not checked: whether the D1 database exists, and what ran on it. That needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
          ],
          migrateTo,
        };
  },

  migrate: async (values, print) => {
    const wrongId = missingDatabase(id)?.fix ?? idProblems(id)[0];

    if (wrongId !== undefined) {
      throw new Error(wrongId);
    }

    const { problems } = await readHistory(id, values, ask);

    if (problems.length > 0) {
      throw new Error(problems.join("\n"));
    }

    print(
      `To undo these migrations, and every write after them, run in apps/app: vp exec cf d1 time-travel restore ${id} ${await restorePoint(id, values, ask)}`,
    );

    const applying = ["migrations", "apply", id, "--mode", "production", "--dir", MIGRATIONS_DIR];

    if (!(await run(values, ["d1", ...applying], print))) {
      throw new Error(
        `cf could not apply the D1 migrations. ${await whatIsMissing(id, values, ask)}`,
      );
    }

    const missing = await missingMigrations(id, fileNames(), [], { values, ask });

    if (missing.length > 0) {
      throw new Error(`The database does not have these migrations: ${missing.join(", ")}.`);
    }
  },

  operator: (values) => operatorOn(id, values),
});
