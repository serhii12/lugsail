import { globSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { tooling } from "#database/tooling";

import cloudflareConfig from "../cloudflare.config.ts";
import { EMAIL, SUPPORT_EMAIL } from "../settings.ts";
import { declaredEmails } from "../src/server/business/email/email.ts";
import { checkHostname } from "./deploy-hostname.ts";
import { emailProblems, missingValues, secretNames, settingProblems } from "./deploy-rules.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

const business = join(import.meta.dirname, "../src/server/business");

// Each feature declares its mails when it loads.
await Promise.all(
  globSync("*/*.ts", { cwd: business }).map(
    (path) => import(pathToFileURL(join(business, path)).href),
  ),
);

const problems = [
  ...settingProblems(worker),
  ...emailProblems({ email: EMAIL, support: SUPPORT_EMAIL }, [...declaredEmails().keys()]),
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
