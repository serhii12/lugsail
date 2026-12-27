import { tooling } from "#database/tooling";

import cloudflareConfig from "../cloudflare.config.ts";
import { BOT_CHECK, EMAIL, PAYMENTS, SUPPORT_EMAIL } from "../settings.ts";
import { declaredEmails } from "../src/server/business/email/email.ts";
import { ONLY_FOR_SALES } from "../src/server/business/orders/orders.ts";
import { checkHostname } from "./deploy-hostname.ts";
import {
  costProblems,
  emailProblems,
  missingValues,
  priceProblems,
  secretNames,
  settingProblems,
  stripeKeyProblems,
} from "./deploy-rules.ts";
import { BUSINESS, readFeatures } from "./system-map.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

// Reading them also declares their mails.
const features = await readFeatures(BUSINESS);

// What only an app that sells something uses.
const isUsed = (name: string) => PAYMENTS !== null || !ONLY_FOR_SALES.has(name);

const used = features.map(({ actions }) => ({
  actions: actions.filter(({ name }) => isUsed(name)),
}));

const problems = [
  ...settingProblems(worker),
  ...emailProblems(
    { email: EMAIL, support: SUPPORT_EMAIL },
    [...declaredEmails().keys()].filter(isUsed),
  ),
  ...costProblems(used, BOT_CHECK),
  ...priceProblems(features, PAYMENTS !== null),
  ...stripeKeyProblems(worker.env, process.env),
  ...missingValues(
    ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", ...secretNames(worker.env)],
    process.env,
  ),
  ...(await tooling.deployProblems(process.env)),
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
