import { Layer } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

import { liveServices } from "../../database/postgres/composition.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { onceActions } from "../contracts/once-actions.ts";
import { onceContract } from "../contracts/once.ts";
import { ordersContract } from "../contracts/orders.ts";
import { ORDERS_TABLE, postgresOrderStore } from "../support/postgres-orders.ts";
import { asSuperuser, createPostgres } from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

beforeAll(async () => {
  database = await createPostgres();
  await asSuperuser(database.owner, ORDERS_TABLE);
});

afterAll(async () => {
  await database.dispose();
});

const live = () => liveServices({ DB: { connectionString: database.app } });

onceActions.forEach((action) => {
  onceContract(action, live);
});

ordersContract(() =>
  Layer.merge(
    live(),
    postgresOrderStore.pipe(Layer.provide(postgresClient(database.app)), Layer.orDie),
  ),
);
