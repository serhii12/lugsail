import { tooling } from "#database/tooling";

const USAGE = "Usage: node scripts/database.ts prepare <dev|e2e> | migrate";

const [command, mode] = process.argv.slice(2);

const run = async (): Promise<void> => {
  if (command === "prepare" && (mode === "dev" || mode === "e2e")) {
    await tooling.prepare(mode);
  } else if (command === "migrate") {
    await tooling.migrate();
  } else {
    throw new Error(USAGE);
  }
};

try {
  await run();
} catch (error) {
  // The message only. Node would also print the fields of the error, and a URL can be one.
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
}
