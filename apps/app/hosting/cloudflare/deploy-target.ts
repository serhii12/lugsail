import { readFile } from "node:fs/promises";

import { Option, Schema } from "effect";

import { databaseFor } from "#database/cloudflare/binding";
import { deployOf } from "#database/cloudflare/deploy";

import cloudflareConfig from "../../cloudflare.config.ts";
import { featureProblems } from "../../scripts/feature-problems.ts";
import { checkMigrations } from "../../scripts/migration-check.ts";
import { EDGE } from "../../settings.ts";
import type { DeployTarget, Values } from "../deploy.ts";
import { CF, type Print, valuesFrom } from "./cf.ts";
import { missingValues, secretNames, settingProblems, stripeKeyProblems } from "./deploy-rules.ts";
import { liveCloud } from "./deploy/live.ts";
import { targetOn } from "./deploy/release.ts";
import { edgeProblems } from "./edge.ts";
import { hidden } from "./hide.ts";
import type { Rollback } from "./rollback-run.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

// Read when the command starts.
const productionId = databaseFor("production").binding.id ?? "";

const database = deployOf(productionId);

const features = await featureProblems();

const appSecrets = secretNames(worker.env);

// What a person types for the make step. It never comes from the shell.
export const typedSecret = database.maker?.secret;

// The account ID is no secret, but a log is no place for it.
const fromShell = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  ...database.secrets,
  ...appSecrets,
];

const secrets = typedSecret === undefined ? fromShell : [...fromShell, typedSecret.name];

const decodeMade = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String })),
);

// Whether the target uses the ID that made.json holds now. Git can put another one there after the start.
export const hasSavedId = async (): Promise<boolean> => {
  const path = new URL("made.json", import.meta.resolve("#database/cloudflare/binding"));
  const made = decodeMade(await readFile(path, "utf8"));

  return Option.isSome(made) && made.value.id === productionId;
};

export const hostnames = worker.domains;

// What a command hands to the target, out of its whole environment.
export const valuesOf = (env: Values): Values => valuesFrom(env, fromShell);

// Shows a line of a program that runs next to the target, such as the build.
export const printWith =
  (values: Values): Print =>
  (line) => {
    console.log(hidden(line, secrets, values));
  };

const cloud = liveCloud({
  worker: { ...worker, needsPaidPlan: worker.limits !== undefined },
  database,
  secrets,
  print: console.log,
  cf: CF,
});

const app: Parameters<typeof targetOn>[1] = {
  name: worker.name,
  problems: (values) => [
    ...settingProblems(worker),
    ...edgeProblems(worker, EDGE),
    ...features,
    // Git and the runner know the base branch, not the values of a release.
    ...checkMigrations(process.env).problems,
    ...stripeKeyProblems(worker.env, values),
    ...missingValues(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", ...appSecrets], values),
  ],
  secrets,
};

export const target: DeployTarget = targetOn(cloud, app);

// What `vp run rollback` works on. Only Cloudflare keeps old secrets with a version, so the yes to them
// goes into the target here, and no other host has to know of it.
export const rollback: Pick<Rollback, "worker" | "secrets" | "versions" | "targetWith"> = {
  worker: worker.name,
  secrets,
  versions: cloud.versions,
  targetWith: (acceptsOldSecrets) => targetOn(cloud, { ...app, acceptsOldSecrets }),
};
