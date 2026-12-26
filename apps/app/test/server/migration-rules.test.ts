import { describe, expect, it } from "vite-plus/test";

import { statementsOf } from "../../database/sql-statements.ts";
import { transactionProblems } from "../../database/transaction-rules.ts";
import { destructiveStatements } from "../../scripts/migration-rules.ts";

describe("destructiveStatements", () => {
  it.each([
    ["on one line", "DROP TABLE notes;"],
    ["over several lines", "DROP\n  TABLE\n  notes;"],
    ["after a comment inside the statement", "DROP /* old */ TABLE notes;"],
    ["with no COLUMN keyword", "ALTER TABLE notes DROP body;"],
    ["as a rename", "ALTER TABLE notes\n  RENAME body TO text;"],
    ["as a truncate", "TRUNCATE notes;"],
    ["as a type change", "ALTER TABLE notes ALTER COLUMN body TYPE varchar(10);"],
    ["as a type change of a quoted name", 'ALTER TABLE t ALTER "user_id" TYPE varchar(1);'],
    ["as a type change with no spaces", 'ALTER TABLE "t"ALTER"user_id"TYPE varchar(1);'],
    ["as a drop of a quoted name", 'ALTER TABLE notes DROP "default";'],
    ["as row security turned off", "ALTER TABLE notes NO FORCE ROW LEVEL SECURITY;"],
    ["inside a DO block", "DO $$ BEGIN EXECUTE format('DROP TABLE notes'); END $$;"],
    ["next to a marker with no reason", "-- allow:\nDROP TABLE notes;"],
  ])("finds one written %s", (_name, sql) => {
    expect(destructiveStatements(sql)).toHaveLength(1);
  });

  it.each([
    ["a new table", "CREATE TABLE notes (id uuid PRIMARY KEY, dropped_at timestamptz);"],
    ["a loosened column", "ALTER TABLE notes ALTER COLUMN body DROP NOT NULL;"],
    ["words in a comment", "-- drop table notes later\nSELECT 1;"],
    ["a quoted name that is a keyword", 'ALTER TABLE notes ADD "drop" text, ADD "type" text;'],
    ["words in a string", "COMMENT ON TABLE notes IS 'do not drop; or rename it';"],
    ["a drop with a reason", "-- allow: no release reads it since v3\nDROP TABLE notes;"],
  ])("accepts %s", (_name, sql) => {
    expect(destructiveStatements(sql)).toEqual([]);
  });

  it("does not let one marker cover the next statement", () => {
    const sql = "-- allow: unused since v3\nDROP TABLE a;\nDROP TABLE b;";

    expect(destructiveStatements(sql)).toEqual(["DROP TABLE b"]);
  });
});

describe("transactionProblems", () => {
  it.each([
    "BEGIN",
    "begin work",
    "START TRANSACTION",
    "COMMIT",
    "COMMIT AND CHAIN",
    "END",
    "ROLLBACK",
    "ROLLBACK TO before",
    "ABORT",
    "SAVEPOINT before",
    "RELEASE before",
    "PREPARE TRANSACTION 'x'",
    "/* now */ COMMIT",
  ])("refuses %s as a statement", (statement) => {
    const problems = transactionProblems(`CREATE TABLE a (n int);\n${statement};\nSELECT 1;`);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(statement);
    expect(problems[0]).toContain("one transaction");
  });

  it.each([
    "CREATE INDEX CONCURRENTLY notes_body ON notes (body)",
    "DROP INDEX CONCURRENTLY notes_body",
    "ALTER TABLE notes DETACH PARTITION old CONCURRENTLY",
  ])("refuses %s, and says why", (statement) => {
    expect(transactionProblems(`${statement};`)).toEqual([
      expect.stringContaining("CONCURRENTLY cannot run in a transaction"),
    ]);
  });

  it.each([
    ["a tag in another case", "SELECT $a$ $A$ ' $a$; COMMIT; --'"],
    ["a tag with letters that are not ASCII", "SELECT $é$ ' $é$; COMMIT; SELECT $é$ ' $é$;"],
    ["a dollar inside a name", "SELECT 1 AS a$b$; COMMIT; SELECT 1 AS a$b$;"],
    ["a comment that ends with a carriage return", "-- note\rCOMMIT;"],
    ["a trigger on a column named begin", "CREATE TRIGGER t BEFORE UPDATE OF begin ON a; COMMIT;"],
    [
      "a body with a name that is a keyword",
      "CREATE FUNCTION f() BEGIN ATOMIC SELECT 1 AS case; END; COMMIT;",
    ],
  ])("still finds COMMIT after %s", (_name, sql) => {
    expect(transactionProblems(sql).join()).toContain("COMMIT");
  });

  it.each([
    ["a comment inside a comment", "/* /* */ ' */ COMMIT; --'", "a comment inside a comment"],
    ["a backslash before a quote", "SELECT E'\\' '; COMMIT; --'", "a backslash before a quote"],
  ])("refuses %s, because we could read it in another way than the database", (_name, sql, why) => {
    expect(transactionProblems(sql).join()).toContain(why);
  });

  it("is not excused by an allow marker", () => {
    expect(transactionProblems("-- allow: we need it\nCOMMIT;")).toHaveLength(1);
  });

  it.each([
    ["a function body", "CREATE FUNCTION f() RETURNS int AS $$ BEGIN RETURN 1; END $$ LANGUAGE x;"],
    ["a DO block", "DO $$ BEGIN PERFORM 1; END $$;"],
    [
      "a standard SQL body",
      "CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT CASE WHEN true THEN 1 END; SELECT 2; END;",
    ],
    [
      "a SQLite trigger",
      "CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET n = 1; DELETE FROM b; END;",
    ],
    ["words in names, strings and comments", `SELECT "commit", 'COMMIT;' AS begin_at; -- END;`],
    ["a refresh, which may run in one", "REFRESH MATERIALIZED VIEW CONCURRENTLY totals;"],
    ["a prepared statement", "PREPARE q AS SELECT 1;"],
  ])("accepts %s", (_name, sql) => {
    expect(transactionProblems(sql)).toEqual([]);
  });
});

describe("statementsOf", () => {
  it.each([
    "CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT CASE WHEN true THEN 1 END; SELECT 2; END",
    "CREATE OR REPLACE FUNCTION f() RETURNS void AS $$ BEGIN RAISE 'begin'; END $$ LANGUAGE plpgsql",
    "CREATE TEMP TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET n = 1; DELETE FROM b; END",
    "CREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW EXECUTE FUNCTION f()",
    "CREATE TABLE a (begin int)",
  ])("keeps a body whole, and ends it there: %s", (statement) => {
    expect(statementsOf(`${statement}; COMMIT;`).map(({ text }) => text)).toEqual([
      statement,
      "COMMIT",
    ]);
  });
});
