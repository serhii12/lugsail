import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { afterAll, beforeAll, beforeEach, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { ownerUrl, superuserUrl } from "../../database/postgres/local.ts";
import { APP_ROLE, migrationFiles } from "../../database/postgres/migrations.ts";
import { smokeDatabase } from "../../hosting/own-server/smoke.ts";
import { asSuperuser } from "../support/postgres.ts";

const name = `lugsail_test_${randomUUID().replaceAll("-", "")}`;
const prefix = `test_${randomUUID().slice(0, 8)}`;

// This server has the real roles already.
const roles = { owner: `${prefix}_owner`, app: `${prefix}_app` };
const url = superuserUrl(name);
const maintenance = superuserUrl("postgres");

const drop = [
  `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`,
  `DROP ROLE IF EXISTS ${roles.owner}, ${roles.app}`,
];

const rolesMade = () =>
  withConnection(maintenance, (sql) =>
    Effect.map(
      sql`SELECT 1 FROM pg_roles WHERE rolname IN (${roles.owner}, ${roles.app})`,
      (rows) => rows.length,
    ),
  );

beforeAll(async () => {
  await asSuperuser(maintenance, drop);
});

beforeEach(async () => {
  await asSuperuser(maintenance, [...drop, `CREATE DATABASE ${name}`]);
});

afterAll(async () => {
  await asSuperuser(maintenance, drop);
});

it("makes both roles for a superuser on an empty database, and the owner has the tables", async () => {
  const made = new URL((await smokeDatabase(url, migrationFiles(), roles)) ?? "");

  const owners = await withConnection(
    url,
    (sql) => sql`SELECT DISTINCT tableowner AS owner FROM pg_tables WHERE schemaname = 'public'`,
  );

  expect([made.username, made.pathname]).toEqual([roles.app, `/${name}`]);
  expect(owners).toEqual([{ owner: roles.owner }]);
  // It signs in, and it is not the superuser.
  expect(
    await withConnection(
      made.href,
      (sql) => sql`SELECT rolsuper AS "isSuper" FROM pg_roles WHERE rolname = current_user`,
    ),
  ).toEqual([{ isSuper: false }]);
});

it("touches nothing in a database that has a table", async () => {
  await asSuperuser(url, ["CREATE TABLE mine (n int)"]);

  expect(await smokeDatabase(url, migrationFiles(), roles)).toBeUndefined();
  expect(await rolesMade()).toBe(0);
});

it("touches nothing on a server that has one of the roles", async () => {
  const one = { ...roles, app: APP_ROLE };

  expect(await smokeDatabase(url, migrationFiles(), one)).toBeUndefined();
  expect(await rolesMade()).toBe(0);
});

it("touches nothing as a role that is no superuser", async () => {
  expect(await smokeDatabase(ownerUrl(name), migrationFiles(), roles)).toBeUndefined();
  expect(await rolesMade()).toBe(0);
});
