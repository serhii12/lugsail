import { deploy } from "#database/cloudflare/deploy";

import cloudflareConfig from "../../cloudflare.config.ts";
import { costProblems } from "../../scripts/cost-rules.ts";
import { BUSINESS, readFeatures } from "../../scripts/system-map.ts";
import { BOT_CHECK } from "../../settings.ts";
import { checkHostname } from "./deploy-hostname.ts";
import { missingValues, secretNames, settingProblems } from "./deploy-rules.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

const problems = [
  ...settingProblems(worker),
  ...costProblems(await readFeatures(BUSINESS), BOT_CHECK),
  ...missingValues(
    ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", ...secretNames(worker.env)],
    process.env,
  ),
  ...(await deploy.deployProblems(process.env)),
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
