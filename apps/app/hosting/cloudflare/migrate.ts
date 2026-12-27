import { databaseFor } from "#database/cloudflare/binding";
import { deployOf } from "#database/cloudflare/deploy";

try {
  await deployOf(databaseFor("production").binding.id ?? "").migrate(process.env);
} catch (error) {
  // The message only. Node would also print the fields of the error, and a URL can be one.
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
}
