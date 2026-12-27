import { deploy } from "#database/cloudflare/deploy";

import cloudflareConfig from "../../cloudflare.config.ts";
import { featureProblems } from "../../scripts/feature-problems.ts";
import { checkAccount } from "./deploy-account.ts";
import { PASS } from "./deploy-api.ts";
import { missingValues, secretNames, settingProblems, stripeKeyProblems } from "./deploy-rules.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

const problems = [
  ...settingProblems(worker),
  ...(await featureProblems()),
  ...stripeKeyProblems(worker.env, process.env),
  ...missingValues(
    ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", ...secretNames(worker.env)],
    process.env,
  ),
  ...(await deploy.deployProblems(process.env)),
];

// Only for finished settings and a token: before that, there is no account and no hostname to ask about.
const account = problems.length === 0 ? await checkAccount(worker, process.env) : PASS;

const all = [...problems, ...account.problems];

for (const note of account.notes) {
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
