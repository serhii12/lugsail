import { tooling } from "#database/tooling";

import cloudflareConfig from "../cloudflare.config.ts";
import { missingValues, placeholderProblems, secretNames } from "./deploy-rules.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

const problems = [
  ...placeholderProblems(worker),
  ...missingValues(
    ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", ...secretNames(worker)],
    process.env,
  ),
  ...(await tooling.deployProblems(process.env)),
];

if (problems.length > 0) {
  console.error(
    [
      `Not ready to deploy. Problems: ${problems.length}`,
      ...problems.map((problem) => `- ${problem}`),
      "The steps are in docs/deploy.md.",
    ].join("\n"),
  );
  process.exitCode = 1;
} else {
  console.log("Ready to deploy.");
}
