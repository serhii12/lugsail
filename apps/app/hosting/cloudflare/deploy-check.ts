import { databaseFor } from "#database/cloudflare/binding";
import { deployOf } from "#database/cloudflare/deploy";

import cloudflareConfig from "../../cloudflare.config.ts";
import { costProblems } from "../../scripts/cost-rules.ts";
import { emailProblems } from "../../scripts/email-rules.ts";
import { isUsed, priceProblems } from "../../scripts/price-rules.ts";
import { BUSINESS, readFeatures } from "../../scripts/system-map.ts";
import { BOT_CHECK, EMAIL, PAYMENTS, SUPPORT_EMAIL } from "../../settings.ts";
import { declaredEmails } from "../../src/server/business/email/email.ts";
import { checkHostname } from "./deploy-hostname.ts";
import { missingValues, secretNames, settingProblems, stripeKeyProblems } from "./deploy-rules.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

// Reading them also declares their mails.
const features = await readFeatures(BUSINESS);

const database = deployOf(databaseFor("production").binding.id ?? "");

const sells = PAYMENTS !== null;

const used = features.map(({ actions }) => ({
  actions: actions.filter(({ name }) => isUsed(name, sells)),
}));

const mails = [...declaredEmails().keys()].filter((name) => isUsed(name, sells));

const problems = [
  ...settingProblems(worker),
  ...emailProblems({ email: EMAIL, support: SUPPORT_EMAIL }, mails),
  ...costProblems(used, BOT_CHECK),
  ...priceProblems(features, sells),
  ...stripeKeyProblems(worker.env, process.env),
  ...missingValues(
    ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", ...secretNames(worker.env)],
    process.env,
  ),
  ...(database.missing === undefined ? [] : [database.missing.fix]),
  ...(await database.deployProblems(process.env)),
];

// Only for finished settings and a token: before that, there is no hostname to ask about.
const hostnames =
  problems.length === 0
    ? await Promise.all(
        worker.domains.map((domain) => checkHostname(domain, worker.name, process.env)),
      )
    : [];

const all = [...problems, ...hostnames.flatMap((hostname) => hostname.problems)];

for (const note of hostnames.flatMap((hostname) => hostname.notes)) {
  console.log(note);
}

if (all.length > 0) {
  console.error(
    [
      `Not ready to deploy. Problems: ${all.length}`,
      ...all.map((problem) => `- ${problem}`),
      "The steps are in docs/deploy.md.",
    ].join("\n"),
  );
  process.exitCode = 1;
} else {
  console.log("Ready to deploy.");
}
