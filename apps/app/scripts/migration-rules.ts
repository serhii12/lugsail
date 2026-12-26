import { type SqlStatement, statementsOf } from "../database/sql-statements.ts";

const DESTRUCTIVE = [
  /\bdrop\b(?!\s+(?:not\s+null|expression)\b)/iu,
  /\brename\b/iu,
  /\btruncate\b/iu,
  /\balter\s+(?:column\s+)?\S+\s+(?:set\s+data\s+)?type\b/iu,
  /\b(?:disable|no\s+force)\s+row\s+level\s+security\b/iu,
];

const ALLOWED = /^--\s*allow:\s*\S/u;

const isAllowed = ({ comments }: SqlStatement): boolean =>
  comments.some((comment) => ALLOWED.test(comment));

// Old code still runs while a deploy rolls out, so a migration may only add.
export const destructiveStatements = (sql: string): ReadonlyArray<string> =>
  statementsOf(sql).flatMap((statement) =>
    DESTRUCTIVE.some((pattern) => pattern.test(statement.code)) && !isAllowed(statement)
      ? [statement.text]
      : [],
  );

const TABLE = String.raw`((?:[^\s.(]+\s*\.\s*)?[^\s.(]+)`;

const NEW_TABLE = new RegExp(String.raw`\bcreate\s+(?:unlogged\s+)?table\s+(?!if\b)${TABLE}`, "iu");

const ALTER_TABLE = new RegExp(
  String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${TABLE}([\s\S]*)`,
  "iu",
);

const UNIQUE_INDEX = new RegExp(
  String.raw`\bcreate\s+unique\s+index\b[\s\S]*?\bon\s+(?:only\s+)?${TABLE}`,
  "iu",
);

const NEEDS_VALUE =
  "The code that runs during the deploy does not write this column, so its inserts would fail. Give the column a default, or leave out NOT NULL.";

const NEEDS_EVERY_VALUE =
  "The code that runs during the deploy may still write null. First release code that always writes a value, and fill the old rows. If the database knows NOT VALID, then add CHECK (... IS NOT NULL) NOT VALID, run VALIDATE CONSTRAINT in a later release, and SET NOT NULL after that.";

const NEEDS_NOT_VALID =
  "This locks the table while the database reads every row. Add the constraint with NOT VALID, and run VALIDATE CONSTRAINT in a later release.";

const NEEDS_UNIQUE_WRITES =
  "The code that runs during the deploy may still write the same value two times. First release code that does not.";

const CONSTRAINT =
  /^(?:constraint\s+\S+\s+)?(check|foreign\s+key|unique|primary\s+key|exclude|not\s+null)\b/iu;

const HAS_VALUE = /\bdefault\b(?!\s+null\b)|\bgenerated\b|\bas\s*\(|^\S+\s+(?:small|big)?serial/iu;

const constraintProblem = (kind: string, action: string): string | undefined => {
  if (/^(?:unique|primary|exclude)/iu.test(kind)) {
    return NEEDS_UNIQUE_WRITES;
  }

  if (/\bnot\s+null\b/iu.test(action)) {
    return NEEDS_EVERY_VALUE;
  }

  return /\bnot\s+valid\b/iu.test(action) ? undefined : NEEDS_NOT_VALID;
};

const actionProblem = (action: string): string | undefined => {
  if (/\bset\s+not\s+null\b/iu.test(action)) {
    return NEEDS_EVERY_VALUE;
  }

  const added = /^\W*add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?([\s\S]*)/iu.exec(action)?.[1];

  if (added === undefined) {
    return undefined;
  }

  const kind = CONSTRAINT.exec(added)?.[1];

  if (kind !== undefined) {
    return constraintProblem(kind, added);
  }

  return /\bnot\s+null\b|\bprimary\s+key\b/iu.test(added) && !HAS_VALUE.test(added)
    ? NEEDS_VALUE
    : undefined;
};

// Splits at the commas that no parenthesis holds.
const actionsOf = (code: string): ReadonlyArray<string> => {
  const actions: string[] = [];
  let [depth, start] = [0, 0];

  for (const { 0: mark, index } of code.matchAll(/[(),]/gu)) {
    if (mark === "," && depth === 0) {
      actions.push(code.slice(start, index));
      start = index + 1;
    } else if (mark !== ",") {
      depth += mark === "(" ? 1 : -1;
    }
  }

  return [...actions, code.slice(start)];
};

// A quoted name is blank here, so it never counts as a table of this file.
const nameOf = (table = ""): string => table.replaceAll(/\s/gu, "").toLowerCase();

const problemsOf = (code: string, isNew: (table?: string) => boolean): ReadonlyArray<string> => {
  const [, indexed] = UNIQUE_INDEX.exec(code) ?? [];

  const altered = code.split(/(?=\balter\s+table\b)/iu).flatMap((part) => {
    const [, table, actions = ""] = ALTER_TABLE.exec(part) ?? [];

    return isNew(table) ? [] : actionsOf(actions).flatMap((action) => actionProblem(action) ?? []);
  });

  return indexed === undefined || isNew(indexed) ? altered : [...altered, NEEDS_UNIQUE_WRITES];
};

// What the running code could break on, or wait for, in a table that it knows.
export const strictStatements = (sql: string): ReadonlyArray<string> => {
  const statements = statementsOf(sql);

  const created = new Set(
    statements.flatMap(({ code }) => {
      const name = nameOf(NEW_TABLE.exec(code)?.[1]);

      return name === "" || name.includes('"') ? [] : [name];
    }),
  );

  return statements
    .filter((statement) => !isAllowed(statement))
    .flatMap(({ text, code }) => {
      const [problem] = problemsOf(code, (table) => created.has(nameOf(table)));

      return problem === undefined ? [] : [`${text}: ${problem}`];
    });
};

// `cf` and this repo must put the files in the same order, and only .sql files in the folder run.
export const nameProblems = (name: string): ReadonlyArray<string> =>
  /^\d{4}_[a-z0-9_]+\.sql$/u.test(name)
    ? []
    : ["A migration is named like 0002_add_notes.sql: four digits, then a-z, 0-9 and _."];
