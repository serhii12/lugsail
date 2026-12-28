import { types } from "node:util";

import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { localClient } from "../../database/d1/local-client.ts";
import { openLocalD1 } from "../../database/d1/local.ts";

let local: Awaited<ReturnType<typeof openLocalD1>>;

beforeAll(async () => {
  local = await openLocalD1("local-client");
  await local.db.prepare("CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT UNIQUE)").run();
}, 30_000);

afterAll(async () => {
  await local.dispose();
});

// Miniflare frees what a proxy stands for once Node collects the proxy, also while a call that names it is on
// its way. With 1,500 calls at once, hundreds failed. So many calls would take the ports of other tests.
it("hands out no statement that is a proxy of Miniflare", () => {
  const statement = local.db.prepare("SELECT ?1");

  expect([local.db, statement, statement.bind(1)].filter(types.isProxy)).toEqual([]);
});

it("gives the answers of D1", async () => {
  const add = local.db.prepare("INSERT INTO notes (text) VALUES (?1) RETURNING id, text");
  const [first, second] = await local.db.batch([add.bind("one"), add.bind(null)]);

  expect([first?.results, second?.results]).toEqual([
    [{ id: 1, text: "one" }],
    [{ id: 2, text: null }],
  ]);
  expect(first?.meta.changes).toBe(1);

  const read = local.db.prepare("SELECT id, text FROM notes WHERE id = ?1");

  expect(await read.bind(1).first()).toEqual({ id: 1, text: "one" });
  expect(await read.bind(1).first("text")).toBe("one");
  expect(await read.bind(9).first()).toBeNull();
  expect(await read.bind(1).raw({ columnNames: true })).toEqual([
    ["id", "text"],
    [1, "one"],
  ]);
});

it("fails with the words of D1, and then keeps nothing of the batch", async () => {
  const add = local.db.prepare("INSERT INTO notes (id, text) VALUES (?1, ?2)");

  await expect(local.db.batch([add.bind(50, "x"), add.bind(51, "x")])).rejects.toThrow(
    /^D1_ERROR: UNIQUE constraint failed: notes\.text/u,
  );
  expect(await local.db.prepare("SELECT count(*) AS n FROM notes WHERE id >= 50").first("n")).toBe(
    0,
  );
});

const failureOn = (db: D1Database) =>
  db
    .prepare("SELECT nope")
    .all()
    .catch((error: Error) => error);

it("names a cause only when the Worker sent one", async () => {
  const silent = new Miniflare({
    workers: [
      {
        config: { name: "silent", compatibilityDate: "2026-12-17" },
        legacy: {
          serviceWorkerScript: `addEventListener("fetch", (event) =>
            event.respondWith(Response.json({ message: "broken" }, { status: 500 })));`,
        },
      },
    ],
  });

  const [without, given] = await Promise.all([
    failureOn(localClient(silent, local.db)),
    failureOn(local.db),
  ]);

  await silent.dispose();

  expect(without).toMatchObject({ message: "broken" });
  expect(without).not.toHaveProperty("cause");
  expect(given).toHaveProperty("cause.message", expect.stringContaining("no such column"));
});

it.each([undefined, Number.NaN, Number.POSITIVE_INFINITY, 1n, new Uint8Array(1)])(
  "refuses to bind %s, which JSON would change",
  (value) => {
    expect(() => local.db.prepare("SELECT ?1").bind(value)).toThrow("Expected");
  },
);
