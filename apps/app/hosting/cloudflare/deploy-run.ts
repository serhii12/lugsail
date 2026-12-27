import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { APP_DIR, childEnv, runCf } from "./cf.ts";
import { questionAfter, questionToMake } from "./deploy-question.ts";
import { describeRelease, describeStep, LOOK_FIRST, refusalOf } from "./deploy-report.ts";
import { hostnames, printWith, target, valuesOf } from "./deploy-target.ts";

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

// The commit that is checked out, or undefined when the files are not exactly that commit.
const cleanCommit = (): string | undefined =>
  git("status", "--porcelain") === "" ? git("rev-parse", "HEAD") : undefined;

const isAgreed = async (question: string): Promise<boolean> => {
  if (yes) {
    return true;
  }

  const terminal = createInterface({ input: process.stdin, output: process.stdout });

  // The input ends with no answer when nobody is there, as in a script.
  const answer = await Promise.race([
    terminal.question(question).catch(() => undefined),
    once(terminal, "close").then(() => undefined),
  ]);

  terminal.close();

  if (answer === undefined) {
    console.error("\nNobody answered. Add --yes to deploy without a question.");
  }

  return answer?.trim() === "yes";
};

const isStill = (commit: string): boolean => {
  const same = cleanCommit() === commit;

  if (!same) {
    console.error("The files or the commit changed since you were asked. Run it again.");
  }

  return same;
};

// Builds the commit that a person agreed to. The files can change while the question waits and while the
// build runs, and the version carries the name of the commit. So this looks again after each of the two.
const isBuilt = async (commit: string, question: string): Promise<boolean> =>
  (await isAgreed(question)) &&
  isStill(commit) &&
  (await runCf({}, ["build", "--mode", "production"], printWith(values))) &&
  isStill(commit);

// True when every step went well and the new version answers.
const deploy = async (): Promise<boolean> => {
  const plan = await target.plan(values);

  for (const note of plan.notes) {
    console.log(note);
  }

  const refusal = refusalOf(plan, "person");

  if (refusal !== undefined) {
    console.error(refusal);

    return false;
  }

  const commit = cleanCommit();

  if (commit === undefined) {
    console.error("Commit or undo your changes first. A release is one commit.");

    return false;
  }

  console.log([`Commit ${commit}:`, ...plan.steps.map(describeStep)].join("\n- "));
  console.log(
    "While DEPLOY_ENABLED is true on GitHub, the pipeline deploys. Then push to main, and do not deploy from here: two deploys at once can cross.",
  );

  const missing = plan.steps.find((step) => step.kind === "provision");

  // Built before the migrations, so a build that fails changes nothing. A run that makes the database
  // ends after that, so it needs no build.
  const isReady =
    missing === undefined
      ? await isBuilt(commit, questionAfter(plan.notes, hostnames))
      : (await isAgreed(questionToMake(missing))) && isStill(commit);

  if (!isReady) {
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
