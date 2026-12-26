import { Layer } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

import { liveServices } from "../../database/postgres/composition.ts";
import { postgresSessionStore } from "../../src/server/business/auth/internal/stores/postgres.ts";
import { postgresIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/postgres.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { idempotencyStoreContract } from "../contracts/idempotency-store.ts";
import { sessionStoreContract } from "../contracts/session-store.ts";
import { signInRaceContract } from "../contracts/sign-in-races.ts";
import { createPostgres } from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

beforeAll(async () => {
  database = await createPostgres();
});

afterAll(async () => {
  await database.dispose();
});

const client = () => Layer.orDie(postgresClient(database.app));

sessionStoreContract(() => postgresSessionStore.pipe(Layer.provide(client())));

signInRaceContract(() => () => liveServices({ DB: { connectionString: database.app } }));

idempotencyStoreContract(() => postgresIdempotencyStore.pipe(Layer.provide(client())));
