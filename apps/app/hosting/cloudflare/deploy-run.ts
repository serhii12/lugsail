import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { APP_DIR, childEnv, runCf } from "./cf.ts";
import { PLAN_NOT_CHECKED } from "./deploy-plan.ts";
import { describeRelease, describeStep, LOOK_FIRST, refusalOf } from "./deploy-report.ts";
import { printWith, target, valuesOf } from "./deploy-target.ts";

// `vp run deploy`: a person deploys the commit that is checked out.
const values = valuesOf(process.env);

const { yes } = parseArgs({ options: { yes: { type: "boolean", default: false } } }).values;

const git = (...args: ReadonlyArray<string>): string =>
  execFileSync("git", args, { cwd: APP_DIR, encoding: "utf8" }).trim();

// Prints nothing of its own but the state of the new version.
const verify = (commit: string): boolean =>
  spawnSync(process.execPath, [join(import.meta.dirname, "deploy-verify.ts"), commit], {
    cwd: APP_DIR,
    env: childEnv({}),
    stdio: "inherit",
  }).status === 0;

const isAgreed = async (question: string): Promise<boolean> => {
  if (yes) {
    return true;
  }

  if (!process.stdin.isTTY) {
    console.error("Nobody can answer here. Add --yes to deploy without a question.");

    return false;
  }

  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question(question);

  terminal.close();

  return answer.trim() === "yes";
};

// True when every step went well and the new version answers.
const deploy = async (): Promise<boolean> => {
  const plan = await target.plan(values);

  for (const note of plan.notes) {
    console.log(note);
  }

  const refusal = refusalOf(plan);

  if (refusal !== undefined) {
    console.error(refusal);

    return false;
  }

  // The version carries the name of the commit, so it must hold that commit and nothing else.
  if (git("status", "--porcelain") !== "") {
    console.error("Commit or undo your changes first. A release is one commit.");

    return false;
  }

  const commit = git("rev-parse", "HEAD");

  console.log([`Commit ${commit}:`, ...plan.steps.map(describeStep)].join("\n- "));
  console.log(
    "While DEPLOY_ENABLED is true on GitHub, the pipeline deploys. Then push to main, and do not deploy from here: two deploys at once can cross.",
  );

  const question = plan.notes.includes(PLAN_NOT_CHECKED)
    ? "The limits in cloudflare.config.ts need Workers Paid. Is it on, and shall this go to production? Type yes: "
    : "Shall this go to production? Type yes: ";

  // Built before the migrations, so a build that fails changes nothing.
  if (
    !(await isAgreed(question)) ||
    !(await runCf({}, ["build", "--mode", "production"], printWith(values)))
  ) {
    console.error("Nothing was deployed.");

    return false;
  }

  const released = await target.release(commit, values, "person");

  console.log(describeRelease(released));

  if (released.kind === "uncertain") {
    // Only to show which version answers. It says nothing about the step that failed.
    verify(commit);
    console.error(LOOK_FIRST);

    return false;
  }

  return released.kind === "released" && verify(commit);
};

if (!(await deploy())) {
  process.exitCode = 1;
}
