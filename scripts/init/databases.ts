import type { Database } from "./answers.ts";
import type { Files } from "./files.ts";

const WORDS: Record<Database, RegExp> = {
  d1: /\bd1\b|\bD1_|miniflare/iu,
  postgres:
    /postgres|sql-pg|hyperdrive|pgbouncer|docker compose|compose\.yaml|DATABASE_OWNER_URL|planetscale|supabase|\bneon\b/iu,
};

const OTHER: Record<Database, Database> = { d1: "postgres", postgres: "d1" };

export const otherThan = (picked: Database): Database => OTHER[picked];

export const names = (text: string, database: Database): boolean => WORDS[database].test(text);

// A part of the path is the name of the database, or starts with it, as in `d1.test.ts`.
export const belongsTo = (path: string, database: Database): boolean =>
  (database === "postgres" && path === "compose.yaml") ||
  path
    .split("/")
    .some((part) => part.startsWith(database) && /^(?:$|[.-])/u.test(part.slice(database.length)));

interface MixedEdit {
  readonly path: string;
  // The database that goes. Without it, the edit applies to both.
  readonly removed?: Database;
  readonly find: RegExp;
  readonly replace?: (picked: Database) => string;
}

const BUNDLE_TEST = "apps/app/e2e/bundle.spec.ts";

// Code that serves both databases in one file. Each edit must still match, or the plan fails.
const MIXED: ReadonlyArray<MixedEdit> = [
  {
    path: "apps/app/package.json",
    find: /(?<="#database\/\*": "\.\/database\/)\w+/u,
    replace: (picked) => picked,
  },
  {
    path: "vite.config.ts",
    removed: "d1",
    find: / {6}\{\n {8}\/\/ Miniflare .*\n {8}files: .*\n {8}rules: .*\n {6}\},\n/u,
  },
  {
    path: "apps/app/doctor.config.ts",
    removed: "postgres",
    find: / {4}\/\/ Runs the migration files.*\n {4}overrides: \[\n(?: {5,}.*\n)* {4}\],\n/u,
  },
  { path: BUNDLE_TEST, removed: "d1", find: /^ {2}d1: \[.*\],\n/mu },
  { path: BUNDLE_TEST, removed: "postgres", find: /^ {2}postgres: \[.*\],\n/mu },
  { path: BUNDLE_TEST, find: / and nothing of the other/u },
  { path: BUNDLE_TEST, find: / {2}const \{ imports \} = .*\n {2}const picked = .*\n\n/u },
  { path: BUNDLE_TEST, find: / {2}expect\(MARKERS\[picked === .*\n/u },
  { path: BUNDLE_TEST, find: /MARKERS\[picked\]/u, replace: (picked) => `MARKERS.${picked}` },
];

export const editMixed = (path: string, text: string, picked: Database): string => {
  let edited = text;

  for (const { path: target, removed = OTHER[picked], find, replace } of MIXED) {
    if (target === path && removed === OTHER[picked]) {
      if (!find.test(edited)) {
        throw new Error(`${path} changed, so scripts/init/databases.ts no longer finds ${find}`);
      }

      edited = edited.replace(find, () => replace?.(picked) ?? "");
    }
  }

  return edited;
};

const IMPORT = /\b(?:from|import) "(@[^/"]+\/[^/"]+|[^./#@"][^/"]*)/gu;

const packagesIn = (files: Files): ReadonlySet<string> =>
  new Set(
    [...files]
      .filter(([path]) => /\.tsx?$/u.test(path))
      .flatMap(([, text]) => [...text.matchAll(IMPORT)].map(([, name = ""]) => name)),
  );

// The packages that only the removed files import.
export const unusedPackages = (removed: Files, kept: Files): ReadonlyArray<string> => {
  const used = packagesIn(kept);

  return [...packagesIn(removed)].filter((name) => !name.startsWith("node:") && !used.has(name));
};
