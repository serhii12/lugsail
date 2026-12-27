import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";

import { featureProblems } from "../../scripts/feature-problems.ts";
import { PRODUCTION_ORIGIN, SIGN_IN } from "../../settings.ts";
import { deployProblems } from "./deploy-rules.ts";

const ROOT = join(import.meta.dirname, "../../../..");

const CALLERS = ["deploy", "rollback", "restore-drill"].map(
  (name) => `.github/workflows/${name}.yml`,
);

const read = (path: string) =>
  existsSync(join(ROOT, path)) ? parse(readFileSync(join(ROOT, path), "utf8")) : null;

const problems = [
  ...deployProblems({
    origin: PRODUCTION_ORIGIN,
    signIn: SIGN_IN,
    kamal: read("config/deploy.yml"),
    callers: Object.fromEntries(CALLERS.map((path) => [path, read(path)])),
  }),
  ...(await featureProblems()),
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
