// The one order of migration files, here and in `cf d1 migrations apply`: by the number in front, then
// by code point.
export const byMigrationOrder = (a: string, b: string): number =>
  Number.parseInt(a, 10) - Number.parseInt(b, 10) || (a < b ? -1 : Number(a > b));

// A new file must come after every file that is there already. If not, it runs last in one database and
// earlier in a new one, so the two can differ.
export const orderProblems = (
  existing: ReadonlyArray<string>,
  added: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const newest = existing.toSorted(byMigrationOrder).at(-1);

  return added.flatMap((name) =>
    newest !== undefined && byMigrationOrder(name, newest) < 0
      ? [
          `${name} comes before ${newest}, which is there already. Give the newer of the two the next free number. If only your local database is ahead, delete that database.`,
        ]
      : [],
  );
};
