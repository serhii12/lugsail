import { statementsOf, unclearTokens } from "./sql-statements.ts";

// Also after a semicolon that we take for a part of a body, in case we are wrong about the body.
const CONTROL =
  /^end\b|(?:^|;)\s*(?:begin|start\s+transaction|commit|rollback|abort|savepoint|release|prepare\s+transaction)\b/iu;

// Refreshing a view is the one CONCURRENTLY that Postgres runs inside a transaction.
const NEEDS_NO_TRANSACTION = /^(?!refresh\b)[\s\S]*\bconcurrently\b/iu;

// All new files run in one transaction. A statement that ends it would keep half a release.
export const transactionProblems = (sql: string): ReadonlyArray<string> => {
  const statements = statementsOf(sql);

  return [
    ...unclearTokens(sql).map(
      (token) =>
        `${token}: a comment inside a comment, or a backslash before a quote, can hide code from this check. Take the inner comment out, or write the backslash as chr(92).`,
    ),
    ...statements
      .filter(({ code }) => CONTROL.test(code))
      .map(
        ({ text }) =>
          `${text}: all migrations run in one transaction, so no file starts or ends one. Take that out.`,
      ),
    ...statements
      .filter(({ code }) => NEEDS_NO_TRANSACTION.test(code))
      .map(
        ({ text }) =>
          `${text}: CONCURRENTLY cannot run in a transaction, and migrations always do. Take the word out. For a big table, first build the index by hand, then add it here with IF NOT EXISTS.`,
      ),
  ];
};
