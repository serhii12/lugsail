import { databaseFor } from "#database/cloudflare/binding";
import { deployOf } from "#database/cloudflare/deploy";

import { askPerson } from "../ask.ts";
import { operate } from "../operator.ts";
import { valuesFrom } from "./cf.ts";

// `vp run operator`: a person acts on the production database.
const database = deployOf(databaseFor("production").binding.id ?? "");

const { exitCode, stdout, stderr } = await operate(
  // The question goes to stderr, so that stdout holds only the result.
  { args: process.argv.slice(2), ask: (question) => askPerson(question, process.stderr) },
  database.operator(valuesFrom(process.env, database.secrets)),
);

process.stdout.write(stdout);

process.stderr.write(stderr);

process.exitCode = exitCode;
