import { describe, expect, it } from "vite-plus/test";

import { statementsOf } from "../../database/sql-statements.ts";
import { transactionProblems } from "../../database/transaction-rules.ts";
import {
  destructiveStatements,
  nameProblems,
  strictStatements,
} from "../../scripts/migration-rules.ts";

describe("destructiveStatements", () => {
  it.each([
    ["as a rename", "ALTER TABLE notes\n  RENAME body TO text;"],
    ["as a truncate", "TRUNCATE notes;"],
    ["as a type change", "ALTER TABLE notes ALTER COLUMN body TYPE varchar(10);"],
    ["as a type change with no spaces", 'ALTER TABLE "t"ALTER"user_id"TYPE varchar(1);'],
    ["as row security turned off", "ALTER TABLE notes NO FORCE ROW LEVEL SECURITY;"],
    ["inside a DO block", "DO $$ BEGIN EXECUTE format('DROP TABLE notes'); END $$;"],
    ["as a lost default", "ALTER TABLE notes ALTER COLUMN body DROP DEFAULT;"],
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

// The release that runs during a deploy does not know the new column or constraint.
describe("strictStatements", () => {
  it.each([
    ["ALTER TABLE login_attempts ADD COLUMN extra text NOT NULL"],
    ["ALTER TABLE t ADD COLUMN a text DEFAULT 'x', ADD b text NOT NULL"],
    ["ALTER TABLE t ADD a text NOT NULL, ADD COLUMN b text DEFAULT 'x'"],
    ["ALTER TABLE t ADD a text NOT NULL DEFAULT NULL"],
    ['ALTER TABLE "t"ADD"a"text NOT NULL'],
    ["ALTER TABLE t ADD a text CHECK (a IS NOT NULL)"],
    ["DO $$ BEGIN ALTER TABLE t ADD a text NOT NULL; END $$"],
    ["ALTER TABLE t ALTER COLUMN a SET NOT NULL"],
    ["ALTER TABLE t ADD CONSTRAINT c CHECK (n > 0)"],
    ["ALTER TABLE t ADD CONSTRAINT c CHECK (a IS NOT NULL) NOT VALID"],
    ["ALTER TABLE t ADD CONSTRAINT c NOT NULL a NOT VALID"],
    ["ALTER TABLE t ADD UNIQUE (a)"],
    ["CREATE UNIQUE INDEX i ON t (a)"],
  ])("refuses %s, and accepts it with a reason", (statement) => {
    expect(strictStatements(`${statement};`)).toEqual([expect.stringContaining(statement)]);
    expect(strictStatements(`-- allow: every release writes it\n${statement};`)).toEqual([]);
  });

  it.each([
    ["ALTER TABLE t ADD COLUMN a text"],
    ["ALTER TABLE t ADD COLUMN a numeric(4, 2) NOT NULL DEFAULT 0, ADD b text"],
    ["ALTER TABLE t ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY NOT NULL"],
    ["ALTER TABLE t ADD CONSTRAINT c CHECK (n > 0) NOT VALID"],
    ["ALTER TABLE t ADD FOREIGN KEY (a) REFERENCES b (id) NOT VALID"],
    ["ALTER TABLE t VALIDATE CONSTRAINT c"],
    ["CREATE INDEX i ON t (a)"],
    ["CREATE TABLE n (a text NOT NULL); ALTER TABLE n ADD CHECK (a <> ''), ADD b text NOT NULL"],
    ["CREATE TABLE n (a text NOT NULL); CREATE UNIQUE INDEX i ON n (a)"],
  ])("accepts %s", (sql) => {
    expect(strictStatements(`${sql};`)).toEqual([]);
  });
});

describe("nameProblems", () => {
  it.each(["2_late.sql", "0002-late.sql", "0002_Late.sql", "0002_late.SQL", "old/0002_late.sql"])(
    "refuses %s",
    (name) => {
      expect(nameProblems(name)).toHaveLength(1);
    },
  );

  it("accepts four digits and a name", () => {
    expect(nameProblems("0002_idempotency_answer.sql")).toEqual([]);
  });
});

describe("transactionProblems", () => {
  it.each([
    "BEGIN",
    "START TRANSACTION",
    "COMMIT",
    "END",
    "ROLLBACK",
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

  it.each(["CREATE INDEX CONCURRENTLY notes_body ON notes (body)"])(
    "refuses %s, and says why",
    (statement) => {
      expect(transactionProblems(`${statement};`)).toEqual([
        expect.stringContaining("CONCURRENTLY cannot run in a transaction"),
      ]);
    },
  );

  it.each([
    ["a tag in another case", "SELECT $a$ $A$ ' $a$; COMMIT; --'"],
    ["a tag with letters that are not ASCII", "SELECT $é$ ' $é$; COMMIT; SELECT $é$ ' $é$;"],
    ["a dollar inside a name", "SELECT 1 AS a$b$; COMMIT; SELECT 1 AS a$b$;"],
    ["a comment that ends with a carriage return", "-- note\rCOMMIT;"],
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
  it.each(["CREATE TEMP TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET n = 1; DELETE FROM b; END"])(
    "keeps a body whole, and ends it there: %s",
    (statement) => {
      expect(statementsOf(`${statement}; COMMIT;`).map(({ text }) => text)).toEqual([
        statement,
        "COMMIT",
      ]);
    },
  );
});
