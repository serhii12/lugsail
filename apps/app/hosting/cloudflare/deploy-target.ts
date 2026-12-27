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

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

const database = deployOf(databaseFor("production").binding.id ?? "");

const features = await featureProblems();

const appSecrets = secretNames(worker.env);

const secrets = ["CLOUDFLARE_API_TOKEN", ...database.secrets, ...appSecrets];

export const hostnames = worker.domains;

// What a command hands to the target, out of its whole environment.
export const valuesOf = (env: Values): Values => valuesFrom(env, secrets);

// Shows a line of a program that runs next to the target, such as the build.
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
      ...edgeProblems(worker.domains, EDGE),
      ...features,
      // Git and the runner know the base branch, not the values of a release.
      ...checkMigrations(process.env).problems,
      ...stripeKeyProblems(worker.env, values),
      ...missingValues(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", ...appSecrets], values),
    ],
    secrets,
  },
);
