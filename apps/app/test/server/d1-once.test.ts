import { Layer } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

import { liveServices } from "../../database/d1/cloudflare/composition.ts";
import { applyMigrations, migrationFiles } from "../../database/d1/migrations.ts";
import { onceActions } from "../contracts/once-actions.ts";
import { type FindKey, onceContract } from "../contracts/once.ts";
import { postersContract } from "../contracts/posters.ts";
import { d1PosterStore, POSTERS_TABLE } from "../support/d1-posters.ts";
import { createD1, findKeyIn } from "../support/d1.ts";

let database: Awaited<ReturnType<typeof createD1>>;

beforeAll(async () => {
  database = await createD1();
  await applyMigrations(database.db, [
    ...migrationFiles(),
    { name: "9999_posters.sql", sql: POSTERS_TABLE },
  ]);
}, 30_000);

afterAll(async () => {
  await database.dispose();
});

const live = () => liveServices({ DB: database.db });
const findKey: FindKey = (key) => findKeyIn(database.db)(key);

onceActions.forEach((action) => {
  onceContract(action, live, findKey);
});

postersContract(() => Layer.merge(live(), d1PosterStore(database.db)), findKey);
