import { describe, expect, it } from "vite-plus/test";

import { statementsOf } from "../../database/sql-statements.ts";
import { transactionProblems } from "../../database/transaction-rules.ts";
import { migrationProblems } from "../../scripts/migration-rules.ts";

const ADD = "ALTER TABLE login_attempts ADD COLUMN";

// The release that runs during a deploy knows neither the statement nor what it adds.
describe("migrationProblems", () => {
  it.each([
    `${ADD} extra text UNIQUE`,
    `${ADD} extra text DEFAULT '' CHECK (extra <> '')`,
    `${ADD} ref text REFERENCES sessions(id_hash)`,
    `${ADD} pk text PRIMARY KEY DEFAULT 'x'`,
    `${ADD} generated text NOT NULL`,
    `${ADD} "generated" text NOT NULL`,
    `${ADD} extra text NOT NULL DEFAULT (NULL)`,
    `${ADD} extra text NOT NULL DEFAULT NULL`,
    `${ADD} channel text NOT NULL DEFAULT 'web' UNIQUE`,
    `${ADD} n bigint GENERATED ALWAYS AS IDENTITY`,
    `${ADD} n bigserial`,
    `${ADD} n integer NOT NULL DEFAULT 'x'`,
    `${ADD} at timestamptz DEFAULT now()`,
    `${ADD} extra a_domain`,
    'ALTER TABLE "t"ADD"a"text NOT NULL',
    "ALTER TABLE t ALTER COLUMN a SET NOT NULL",
    "ALTER TABLE t ALTER COLUMN a DROP DEFAULT",
    "ALTER TABLE t ADD CONSTRAINT c CHECK (n > 0)",
    "ALTER TABLE t ADD CONSTRAINT c CHECK (n > 0) NOT VALID",
    "ALTER TABLE t ADD UNIQUE (a)",
    "ALTER TABLE t ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE t RENAME a TO b",
    'ALTER TABLE "t"ALTER"user_id"TYPE varchar(1)',
    "CREATE UNIQUE INDEX i ON t (a)",
    "CREATE INDEX i ON t (a)",
    "CREATE INDEX IF NOT EXISTS i ON t (a)",
    "CREATE INDEX i ON t ((1 / n))",
    "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW EXECUTE FUNCTION f()",
    "CREATE POLICY p ON t AS RESTRICTIVE USING (false)",
    "CREATE TABLE n (a int) INHERITS (t)",
    "CREATE OR REPLACE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql",
    "CREATE FUNCTION f() RETURNS int AS $$ DROP TABLE t; SELECT 1 $$ LANGUAGE sql",
    "CREATE FUNCTION f() RETURNS int AS 'DROP TABLE t; SELECT 1' LANGUAGE sql",
    "GRANT TRIGGER ON t TO app",
    "DELETE FROM t",
    "TRUNCATE t",
    "DROP TABLE t",
    "DO $$ BEGIN CREATE UNIQUE INDEX i ON t (a); END $$",
    "SELECT remove_all()",
  ])("refuses %s, and accepts it with a reason", (statement) => {
    expect(migrationProblems(`${statement};`)).toEqual([expect.stringContaining(statement)]);
    expect(migrationProblems(`-- allow: every release fits it\n${statement};`)).toEqual([]);
  });

  it.each([
    `${ADD} a text, ADD b text NOT NULL`,
    "ALTER TABLE t DROP COLUMN a, DROP COLUMN b",
    "DROP TABLE a, b",
    "DO $$ BEGIN ALTER TABLE t ADD a text; CREATE UNIQUE INDEX i ON t (a); END $$",
    "DO $$ BEGIN CREATE UNIQUE INDEX i ON t (a); CREATE UNIQUE INDEX j ON t (b); END $$",
    "DO $x$ BEGIN ALTER TABLE t DROP a, DROP b; END $x$",
    "DO 'BEGIN DROP TABLE a; END'",
  ])("refuses %s also with a reason, because it may do more than one thing", (statement) => {
    expect(migrationProblems(`-- allow: every release fits it\n${statement};`)).toEqual([
      expect.stringContaining("Split it"),
    ]);
  });

  it.each([
    ["at the end of the statement before", "CREATE TABLE n (id int); -- allow: x\nDROP TABLE t;"],
    ["with an empty line below", "-- allow: x\n\nDROP TABLE t;"],
    ["with another comment below", "-- allow: x\n-- more\nDROP TABLE t;"],
    ["with no reason", "-- allow: ...\nDROP TABLE t;"],
    ["inside the statement", "DROP TABLE\n-- allow: x\nt;"],
    ["above the statement before", "-- allow: x\nDROP TABLE a;\nDROP TABLE t;"],
  ])("takes no excuse %s", (_name, sql) => {
    expect(migrationProblems(sql)).toEqual([expect.stringContaining("t: Migrations only add")]);
  });

  it.each([
    `${ADD} extra text`,
    `${ADD} IF NOT EXISTS "drop" text, ADD generated varchar(8)`,
    `${ADD} a numeric(4, 2) NOT NULL DEFAULT 0, ADD b text COLLATE "C" DEFAULT 'x' NOT NULL`,
    `${ADD} a jsonb NOT NULL DEFAULT '{}'::jsonb, ADD b text[], ADD c boolean DEFAULT false`,
    "ALTER TABLE t ALTER COLUMN a DROP NOT NULL",
    "ALTER TABLE t VALIDATE CONSTRAINT c",
    "COMMENT ON TABLE t IS 'do not drop; or rename it'",
    "GRANT SELECT, UPDATE (a, b) ON t TO app",
    "CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql",
    "-- drop table t later\nCREATE TABLE n (id uuid PRIMARY KEY, dropped_at timestamptz)",
  ])("accepts %s", (sql) => {
    expect(migrationProblems(`${sql};`)).toEqual([]);
  });

  const ON_NEW = `ALTER TABLE n ADD CHECK (a <> ''), ADD b text NOT NULL;
    CREATE UNIQUE INDEX i ON n (a);
    CREATE TRIGGER g BEFORE DELETE ON n BEGIN SELECT 1; END;
    INSERT INTO n (a) VALUES ('x');`;

  it("accepts on a table of the same file what it refuses on one that is there", () => {
    expect(migrationProblems(`CREATE TABLE n (a text NOT NULL); ${ON_NEW}`)).toEqual([]);
    expect(migrationProblems(`CREATE TABLE IF NOT EXISTS n (a text); ${ON_NEW}`)).toHaveLength(4);
    expect(migrationProblems(`CREATE TABLE n2 (a text); ${ON_NEW}`)).toHaveLength(4);
  });

  it.each([
    "CREATE TRIGGER g AFTER INSERT ON t BEGIN UPDATE a SET n = 1 FROM b JOIN c on n; END",
    "INSERT INTO n SELECT remove_all()",
  ])("refuses %s next to a new table", (sql) => {
    expect(migrationProblems(`CREATE TABLE n (a int);\n${sql};`)).toHaveLength(1);
  });

  it("refuses VALIDATE CONSTRAINT next to a statement whose lock would wait for it", () => {
    expect(
      migrationProblems("ALTER TABLE t ADD a text; ALTER TABLE t VALIDATE CONSTRAINT c;"),
    ).toEqual([expect.stringContaining("a file of its own")]);
  });

  it.each([
    ["a backtick", "CREATE TABLE n (`it's` int); DROP TABLE t; --'\n)"],
    ["a bracket", "CREATE TABLE n ([it's] int); DROP TABLE t; --'\n)"],
    ["a bracket after a word", "CREATE TABLE n (a[it's] int); DROP TABLE t; --'\n)"],
    ["a carriage return", "-- x\r'\nDROP TABLE t; --'"],
  ])("refuses %s that hides code from it", (_name, sql) => {
    expect(migrationProblems(sql)).toHaveLength(1);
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
