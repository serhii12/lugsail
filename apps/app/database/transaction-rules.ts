import { statementsOf } from "./sql-statements.ts";

const CONTROL =
  /^(?:begin|start\s+transaction|commit|end|rollback|abort|savepoint|release|prepare\s+transaction)\b/iu;

const DOLLAR_BODY = /(\$\w*\$)[\s\S]*?\1/gu;

// Refreshing a view is the one CONCURRENTLY that Postgres runs inside a transaction.
const needsNoTransaction = (code: string): boolean =>
  /\bconcurrently\b/iu.test(code.replaceAll(DOLLAR_BODY, "")) && !/^refresh\b/iu.test(code);

// All new files run in one transaction. A statement that ends it would keep half a release.
export const transactionProblems = (sql: string): ReadonlyArray<string> =>
  statementsOf(sql).flatMap(({ text, code }) => {
    if (CONTROL.test(code)) {
      return [
        `${text}: all migrations run in one transaction, so a file cannot start or end one. Take this statement out.`,
      ];
    }

    return needsNoTransaction(code)
      ? [
          `${text}: CONCURRENTLY cannot run in a transaction, and migrations always do. Take the word out. For a big table, first build the index by hand, then add it here with IF NOT EXISTS.`,
        ]
      : [];
  });
