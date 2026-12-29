import { readFile } from "node:fs/promises";

import { Option, Schema } from "effect";

import { databaseFor } from "#database/cloudflare/binding";
import { deployOf } from "#database/cloudflare/deploy";

import { featureProblems } from "../../scripts/feature-problems.ts";
import { checkMigrations } from "../../scripts/migration-check.ts";
import { EDGE, SIGN_IN, TRACE_SAMPLE_RATE } from "../../settings.ts";
import type { DeployTarget, Values } from "../deploy.ts";
import { CF, type Print, valuesFrom } from "./cf.ts";
import { missingValues, settingNotes, settingProblems, stripeKeyProblems } from "./deploy-rules.ts";
import { liveCloud } from "./deploy/live.ts";
import { targetOn } from "./deploy/release.ts";
import { edgeProblems } from "./edge.ts";
import { hidden } from "./hide.ts";
import { appSecrets, fromShell, secrets, worker } from "./production.ts";

const productionId = databaseFor("production").binding.id ?? "";

const database = deployOf(productionId);

const features = await featureProblems();

// It never comes from the shell.
export const typedSecret = database.maker?.secret;

const decodeMade = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String })),
);

// Git can put another ID in made.json after the start.
export const hasSavedId = async (): Promise<boolean> => {
  const path = new URL("made.json", import.meta.resolve("#database/cloudflare/binding"));
  const made = decodeMade(await readFile(path, "utf8"));

  return Option.isSome(made) && made.value.id === productionId;
};

export const hostnames = worker.domains;

export const valuesOf = (env: Values): Values => valuesFrom(env, fromShell);

export const printWith =
  (values: Values): Print =>
  (line) => {
    console.log(hidden(line, secrets, values));
  };

export const target: DeployTarget = targetOn(
  liveCloud({
    worker: { ...worker, needsPaidPlan: worker.limits !== undefined },
    database,
    secrets,
    print: console.log,
    cf: CF,
  }),
  {
    name: worker.name,
    problems: (values) => [
      ...settingProblems(worker),
      ...edgeProblems(worker, EDGE),
      ...features,
      ...checkMigrations(process.env).problems,
      ...stripeKeyProblems(worker.env, values),
      ...missingValues(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", ...appSecrets], values),
    ],
    notes: settingNotes(SIGN_IN, TRACE_SAMPLE_RATE),
    secrets,
  },
);
