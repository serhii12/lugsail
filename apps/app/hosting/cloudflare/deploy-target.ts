import { databaseFor } from "#database/cloudflare/binding";
import { deployOf } from "#database/cloudflare/deploy";

import cloudflareConfig from "../../cloudflare.config.ts";
import { costProblems } from "../../scripts/cost-rules.ts";
import { emailProblems } from "../../scripts/email-rules.ts";
import { checkMigrations } from "../../scripts/migration-check.ts";
import { isUsed, priceProblems } from "../../scripts/price-rules.ts";
import { BUSINESS, readFeatures } from "../../scripts/system-map.ts";
import { BOT_CHECK, EMAIL, PAYMENTS, SUPPORT_EMAIL } from "../../settings.ts";
import { declaredEmails } from "../../src/server/business/email/email.ts";
import type { DeployTarget, Values } from "../deploy.ts";
import { CF, type Print, valuesFrom } from "./cf.ts";
import { missingValues, secretNames, settingProblems, stripeKeyProblems } from "./deploy-rules.ts";
import type { AccountPlan } from "./deploy/cloud.ts";
import { liveCloud } from "./deploy/live.ts";
import { targetOn } from "./deploy/release.ts";
import { hidden } from "./hide.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

const database = deployOf(databaseFor("production").binding.id ?? "");

// Reading them also declares their mails.
const features = await readFeatures(BUSINESS);

const sells = PAYMENTS !== null;

const used = features.map(({ actions }) => ({
  actions: actions.filter(({ name }) => isUsed(name, sells)),
}));

const mails = [...declaredEmails().keys()].filter((name) => isUsed(name, sells));

const appSecrets = secretNames(worker.env);

const secrets = ["CLOUDFLARE_API_TOKEN", ...database.secrets, ...appSecrets];

// What a command hands to the target, out of its whole environment.
export const valuesOf = (env: Values): Values => valuesFrom(env, secrets);

// Shows a line of a program that runs next to the target, such as the build.
export const printWith =
  (values: Values): Print =>
  (line) => {
    console.log(hidden(line, secrets, values));
  };

// Nothing reads the plan yet, so it is left to a person.
const readPlan = (): Promise<AccountPlan> => Promise.resolve("not-checked");

export const target: DeployTarget = targetOn(
  liveCloud({ worker, database, readPlan, secrets, print: console.log, cf: CF }),
  {
    name: worker.name,
    hasLimits: worker.limits !== undefined,
    problems: (values) => [
      ...settingProblems(worker),
      ...emailProblems({ email: EMAIL, support: SUPPORT_EMAIL }, mails),
      ...costProblems(used, BOT_CHECK),
      ...priceProblems(features, sells),
      // Git and the runner know the base branch, not the values of a release.
      ...checkMigrations(process.env).problems,
      ...stripeKeyProblems(worker.env, values),
      ...missingValues(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", ...appSecrets], values),
    ],
    secrets,
  },
);
