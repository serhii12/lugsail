import { statementsOf } from "../src/server/foundation/sql-statements.ts";

const DESTRUCTIVE = [
  /\bdrop\b(?!\s+(?:not\s+null|default|identity|expression)\b)/iu,
  /\brename\b/iu,
  /\btruncate\b/iu,
  /\balter\s+(?:column\s+)?\S+\s+(?:set\s+data\s+)?type\b/iu,
  /\b(?:disable|no\s+force)\s+row\s+level\s+security\b/iu,
];

const ALLOWED = /^--\s*allow:\s*\S/u;

// Old code still runs while a deploy rolls out, so a migration may only add.
export const destructiveStatements = (sql: string): ReadonlyArray<string> =>
  statementsOf(sql).flatMap(({ text, code, comments }) =>
    DESTRUCTIVE.some((pattern) => pattern.test(code)) &&
    !comments.some((comment) => ALLOWED.test(comment))
      ? [text]
      : [],
  );
