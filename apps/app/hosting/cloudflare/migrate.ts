import { databaseFor } from "#database/cloudflare/binding";
import { deployOf } from "#database/cloudflare/deploy";

import { valuesFrom } from "./cf.ts";

const database = deployOf(databaseFor("production").binding.id ?? "");

try {
  await database.migrate(valuesFrom(process.env, database.secrets));
} catch (error) {
  // The message only. Node would also print the fields of the error, and a URL can be one.
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
}
