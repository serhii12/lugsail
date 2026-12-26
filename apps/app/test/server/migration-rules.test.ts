import { describe, expect, it } from "vite-plus/test";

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
