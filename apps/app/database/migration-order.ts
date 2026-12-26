const numberOf = (name: string): number => Number.parseInt(name, 10);

export const byNumber = (a: string, b: string): number => numberOf(a) - numberOf(b);

// Each new file needs a number of its own, higher than all that are there. If not, it runs last in one
// database and earlier in a new one, so the two can differ.
export const orderProblems = (
  existing: ReadonlyArray<string>,
  added: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const newest = existing.toSorted(byNumber).at(-1);
  const taken = new Map(existing.map((name) => [numberOf(name), name]));

  return added.toSorted(byNumber).flatMap((name) => {
    const twin = taken.get(numberOf(name));

    taken.set(numberOf(name), name);

    if (twin !== undefined) {
      return [
        `${name} has the same number as ${twin}. Give the newer of the two the next free one.`,
      ];
    }

    return newest !== undefined && byNumber(name, newest) < 0
      ? [
          `${name} comes before ${newest}, which is there already. Give the newer of the two the next free number. If only your local database is ahead, delete that database.`,
        ]
      : [];
  });
};

// What is wrong when a database that ran the files `applied` now gets `files`.
export const runProblems = (
  applied: ReadonlyArray<string>,
  files: ReadonlyArray<string>,
): ReadonlyArray<string> => [
  ...applied.flatMap((name) =>
    files.includes(name)
      ? []
      : [
          `${name} was applied, but the file is gone. Put it back. If only your local database ran it, delete that database.`,
        ],
  ),
  ...orderProblems(
    applied,
    files.filter((name) => !applied.includes(name)),
  ),
];
