import { tooling } from "#database/tooling";

const USAGE = "Usage: node scripts/database.ts prepare <dev|e2e> | migrate";

const [command, mode] = process.argv.slice(2);

if (command === "prepare" && (mode === "dev" || mode === "e2e")) {
  await tooling.prepare(mode);
} else if (command === "migrate") {
  await tooling.migrate();
} else {
  console.error(USAGE);
  process.exitCode = 1;
}
