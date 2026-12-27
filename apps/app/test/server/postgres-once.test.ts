import { Layer } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

import { liveServices } from "../../database/postgres/composition.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { onceActions } from "../contracts/once-actions.ts";
import { type FindKey, onceContract } from "../contracts/once.ts";
import { postersContract } from "../contracts/posters.ts";
import { POSTERS_TABLE, postgresPosterStore } from "../support/postgres-posters.ts";
import { asSuperuser, createPostgres, findKeyIn } from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

beforeAll(async () => {
  database = await createPostgres();
  await asSuperuser(database.owner, POSTERS_TABLE);
});

afterAll(async () => {
  await database.dispose();
});

const live = () => liveServices({ DB: { connectionString: database.app } });
const findKey: FindKey = (key) => findKeyIn(database.superuser)(key);

onceActions.forEach((action) => {
  onceContract(action, live, findKey);
});

postersContract(
  () =>
    Layer.merge(
      live(),
      postgresPosterStore.pipe(Layer.provide(postgresClient(database.app)), Layer.orDie),
    ),
  findKey,
);
