import { servicesOn } from "../../database/postgres/composition.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { asSuperuser, createPostgres } from "./postgres.ts";

export const openTracedPostgres = async () => {
  const database = await createPostgres();

  return {
    ...database,
    services: () => servicesOn(postgresClient(database.app)),
    refuseClaims: () =>
      asSuperuser(database.superuser, [
        `CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           PERFORM pg_sleep(0.2);
           RAISE EXCEPTION 'refused %', NEW.request_key;
         END $$`,
        "CREATE TRIGGER refuse BEFORE INSERT ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION refuse()",
      ]),
  };
};
