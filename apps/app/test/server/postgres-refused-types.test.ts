import { expect, it } from "vite-plus/test";

import { REFUSED_TYPES } from "../../database/postgres/refused-types.ts";
import { migrationProblems } from "../../scripts/migration-rules.ts";

it.each([
  ["CREATE TABLE n (id uuid, at timestamp NOT NULL)", "Use timestamptz"],
  ['CREATE TABLE n (id uuid, "at"timestamp(3) without time zone)', "Use timestamptz"],
  ["CREATE TABLE n (opens timetz)", "Use timestamptz"],
  ["CREATE TABLE n (opens time(3) with time zone)", "Use timestamptz"],
  ["CREATE TABLE n (code char(2), name text)", "Use text"],
  ["CREATE TABLE IF NOT EXISTS n (tags character varying(8)[])", "Use text"],
  ["ALTER TABLE t ADD COLUMN IF NOT EXISTS name varchar(80)", "Use text"],
  ["CREATE TABLE n (id bigserial PRIMARY KEY)", "GENERATED ALWAYS AS IDENTITY"],
  ["CREATE TABLE n (id pg_catalog.serial4)", "GENERATED ALWAYS AS IDENTITY"],
  ["CREATE TABLE n (price money)", "smallest unit"],
  ["ALTER TABLE t ALTER COLUMN price SET DATA TYPE money", "smallest unit"],
])("refuses %s, and accepts it with a reason", (statement, instead) => {
  expect(migrationProblems(`${statement};`, REFUSED_TYPES)).toEqual([
    expect.stringContaining(instead),
  ]);

  expect(migrationProblems(`-- allow: a copy\n${statement};`, REFUSED_TYPES)).toEqual([]);
});

it.each([
  "CREATE TABLE n (a timestamptz, b timestamp(3) with time zone, c time, timestamp text, money bigint)",
  "CREATE TABLE n (a text CHECK (a <> 'x, b money'), char_count integer, serial_no text)",
  "ALTER TABLE t ADD COLUMN timestamp text, ADD money bigint",
])("accepts %s", (statement) => {
  expect(migrationProblems(`${statement};`, REFUSED_TYPES)).toEqual([]);
});
