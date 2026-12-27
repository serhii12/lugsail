import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";

import { costProblems } from "../../scripts/cost-rules.ts";
import { emailProblems } from "../../scripts/email-rules.ts";
import { isUsed, priceProblems } from "../../scripts/price-rules.ts";
import { BUSINESS, readFeatures } from "../../scripts/system-map.ts";
import {
  BOT_CHECK,
  EMAIL,
  PAYMENTS,
  PRODUCTION_ORIGIN,
  SIGN_IN,
  SUPPORT_EMAIL,
} from "../../settings.ts";
import { declaredEmails } from "../../src/server/business/email/email.ts";
import { deployProblems } from "./deploy-rules.ts";

const ROOT = join(import.meta.dirname, "../../../..");

const CALLERS = ["deploy", "rollback", "restore-drill"].map(
  (name) => `.github/workflows/${name}.yml`,
);

const read = (path: string) =>
  existsSync(join(ROOT, path)) ? parse(readFileSync(join(ROOT, path), "utf8")) : null;

// Reading them also declares their mails.
const features = await readFeatures(BUSINESS);

const sells = PAYMENTS !== null;

const used = features.map(({ actions }) => ({
  actions: actions.filter(({ name }) => isUsed(name, sells)),
}));

const mails = [...declaredEmails().keys()].filter((name) => isUsed(name, sells));

const problems = [
  ...deployProblems({
    origin: PRODUCTION_ORIGIN,
    signIn: SIGN_IN,
    kamal: read("config/deploy.yml"),
    callers: Object.fromEntries(CALLERS.map((path) => [path, read(path)])),
  }),
  ...emailProblems({ email: EMAIL, support: SUPPORT_EMAIL }, mails),
  ...costProblems(used, BOT_CHECK),
  ...priceProblems(features, sells),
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
  console.log(
    "Ready to deploy. The secrets are outside of this repo, so nothing here checks them.",
  );
}
