import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { byNumber, orderProblems } from "./migration-order.ts";

export interface MigrationFile {
  readonly name: string;
  readonly sql: string;
}

interface Listing {
  // Such as <database>/0001_init.sql, in the order in which they run.
  readonly paths: ReadonlyArray<string>;
  readonly problems: ReadonlyArray<string>;
}

export const MIGRATIONS = join(import.meta.dirname, "../migrations");

const entriesOf = (folder: string): ReadonlyArray<Dirent> =>
  readdirSync(folder, { withFileTypes: true });

const entryProblem = (entry: Dirent): string | undefined => {
  if (!entry.isFile()) {
    return "is a link or a folder, which not every tool reads. Put the file itself here.";
  }

  return /^\d{4}_[a-z0-9_]+\.sql$/u.test(entry.name)
    ? undefined
    : "is not named like 0002_add_notes.sql: four digits, then a-z, 0-9 and _. Rename it or delete it.";
};

const listDatabase = (root: string, database: string): Listing => {
  const entries = entriesOf(join(root, database));
  const names = entries.map(({ name }) => name).toSorted(byNumber);

  const problems = [
    ...entries.flatMap((entry) => {
      const wrong = entryProblem(entry);

      return wrong === undefined ? [] : [`${entry.name} ${wrong}`];
    }),
    ...orderProblems([], names),
  ];

  return {
    paths: names.map((name) => `${database}/${name}`),
    problems: problems.map((problem) => `${database}/${problem}`),
  };
};

// Every entry is a file that runs or a problem. None is left out in silence, because the build waits for
// the newest one, and `cf` reads the folder with rules of its own.
export const listMigrations = (root: string): Listing => {
  const databases = new Set(
    entriesOf(import.meta.dirname).flatMap((entry) => (entry.isDirectory() ? [entry.name] : [])),
  );

  const listings = entriesOf(root).map((entry) =>
    entry.isDirectory() && databases.has(entry.name)
      ? listDatabase(root, entry.name)
      : {
          paths: [],
          problems: [
            `${entry.name} is not the folder of a database, so nothing runs it. Move it or delete it.`,
          ],
        },
  );

  return {
    paths: listings.flatMap(({ paths }) => paths),
    problems: listings.flatMap(({ problems }) => problems),
  };
};

export const migrationsOf = (database: string): ReadonlyArray<MigrationFile> => {
  const { paths, problems } = listMigrations(MIGRATIONS);

  if (problems.length > 0) {
    throw new Error(`In the folder migrations:\n${problems.join("\n")}`);
  }

  return paths.flatMap((path) => {
    const [folder, name = ""] = path.split("/");

    return folder === database ? [{ name, sql: readFileSync(join(MIGRATIONS, path), "utf8") }] : [];
  });
};
