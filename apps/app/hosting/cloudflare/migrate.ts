import { databaseFor } from "#database/cloudflare/binding";
import { deployOf } from "#database/cloudflare/deploy";

import { valuesFrom } from "./cf.ts";
import { hidden } from "./hide.ts";

const database = deployOf(databaseFor("production").binding.id ?? "");

const secrets = ["CLOUDFLARE_API_TOKEN", ...database.secrets];
const values = valuesFrom(process.env, secrets);

try {
  await database.migrate(values, (line) => {
    console.log(hidden(line, secrets, values));
  });
} catch (error) {
  // The message only. Node would also print the fields of the error, and a URL can be one.
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
}
