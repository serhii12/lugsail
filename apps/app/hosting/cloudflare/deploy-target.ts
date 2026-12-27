import { databaseFor } from "#database/cloudflare/binding";
import { deployOf } from "#database/cloudflare/deploy";

import cloudflareConfig from "../../cloudflare.config.ts";
import { costProblems } from "../../scripts/cost-rules.ts";
import { emailProblems } from "../../scripts/email-rules.ts";
import { isUsed, priceProblems } from "../../scripts/price-rules.ts";
import { BUSINESS, readFeatures } from "../../scripts/system-map.ts";
import { BOT_CHECK, EMAIL, PAYMENTS, SUPPORT_EMAIL } from "../../settings.ts";
import { declaredEmails } from "../../src/server/business/email/email.ts";
import type { DeployTarget } from "../deploy.ts";
import { missingValues, secretNames, settingProblems, stripeKeyProblems } from "./deploy-rules.ts";
import { CF, liveCloud } from "./deploy/live.ts";
import { targetOn } from "./deploy/release.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

const database = deployOf(databaseFor("production").binding.id ?? "");

// Reading them also declares their mails.
const features = await readFeatures(BUSINESS);

const sells = PAYMENTS !== null;

const used = features.map(({ actions }) => ({
  actions: actions.filter(({ name }) => isUsed(name, sells)),
}));

const mails = [...declaredEmails().keys()].filter((name) => isUsed(name, sells));

const secrets = secretNames(worker.env);

export const target: DeployTarget = targetOn(liveCloud({ worker, database, cf: CF }), {
  name: worker.name,
  problems: (values) => [
    ...settingProblems(worker),
    ...emailProblems({ email: EMAIL, support: SUPPORT_EMAIL }, mails),
    ...costProblems(used, BOT_CHECK),
    ...priceProblems(features, sells),
    ...stripeKeyProblems(worker.env, values),
    ...missingValues(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", ...secrets], values),
  ],
  // Only a token with Billing Read can see the plan, and this one must not have it.
  notes: [
    "Not checked: whether the account has the Workers Paid plan. The limits in cloudflare.config.ts need it.",
  ],
  secrets: ["CLOUDFLARE_API_TOKEN", ...database.secrets, ...secrets],
});
