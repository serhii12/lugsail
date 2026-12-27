import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import type { Runner, Step } from "../deploy.ts";
import { APP_DIR, childEnv, runCf } from "./cf.ts";
import { questionAfter, questionToMake } from "./deploy-question.ts";
import { describeRelease, describeStep, LOOK_FIRST, refusalOf } from "./deploy-report.ts";
import { hasSavedId, hostnames, printWith, target, valuesOf } from "./deploy-target.ts";

// `vp run deploy`: deploys the commit that is checked out.
const values = valuesOf(process.env);

const runner: Runner = ["", "0", "false"].includes(process.env["CI"] ?? "") ? "person" : "pipeline";

type Provision = Extract<Step, { kind: "provision" }>;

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

// Undefined when nobody is there.
const ask = async (question: string): Promise<string | undefined> => {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });

  // The input ends with no answer when nobody is there, as in a script.
  const answer = await Promise.race([
    terminal.question(question).catch(() => undefined),
    once(terminal, "close").then(() => undefined),
  ]);

  terminal.close();

  return answer;
};

const isAgreed = async (question: string): Promise<boolean> => {
  if (yes) {
    return true;
  }

  const answer = await ask(question);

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

// The commit that is checked out, or undefined when this run looked at something else.
const commitToRelease = async (): Promise<string | undefined> => {
  const commit = cleanCommit();

  if (commit === undefined) {
    console.error("Commit or undo your changes first. A release is one commit.");

    return undefined;
  }

  if (!(await hasSavedId())) {
    console.error("The ID in made.json changed while this ran. Run it again.");

    return undefined;
  }

  return commit;
};

// A new database costs money and stays, so --yes does not answer this. False when nobody was there.
const isMakeAnswered = async (commit: string, missing: Provision): Promise<boolean> => {
  const answer = await ask(questionToMake(missing));

  if (answer === undefined) {
    console.error("\nNobody answered. --yes is only for a release: a person must say yes to this.");
  }

  if (answer?.trim() === "yes" && isStill(commit)) {
    console.log(describeRelease(await target.release(commit, values, runner)));
  } else {
    console.error("Nothing was deployed.");
  }

  return answer !== undefined;
};

// 0 when every step went well and the new version answers. 2 when a database is missing and nobody was
// there to say yes.
const deploy = async (): Promise<0 | 1 | 2> => {
  const plan = await target.plan(values);

  for (const note of plan.notes) {
    console.log(note);
  }

  const refusal = refusalOf(plan, runner);

  if (refusal !== undefined) {
    console.error(refusal);

    return 1;
  }

  const commit = await commitToRelease();

  if (commit === undefined) {
    return 1;
  }

  const missing = plan.steps.find((step) => step.kind === "provision");

  if (missing !== undefined) {
    // Never 0, because nothing went out.
    return (await isMakeAnswered(commit, missing)) ? 1 : 2;
  }

  console.log([`Commit ${commit}:`, ...plan.steps.map(describeStep)].join("\n- "));
  console.log(
    "While DEPLOY_ENABLED is true on GitHub, the pipeline deploys. Then push to main, and do not deploy from here: two deploys at once can cross.",
  );

  // Built before the migrations, so a build that fails changes nothing.
  if (!(await isBuilt(commit, questionAfter(plan.notes, hostnames)))) {
    console.error("Nothing was deployed.");

    return 1;
  }

  const released = await target.release(commit, values, runner);

  console.log(describeRelease(released));

  if (released.kind === "uncertain") {
    // Only to show which version answers. It says nothing about the step that failed.
    verify(commit);
    console.error(LOOK_FIRST);

    return 1;
  }

  return released.kind === "released" && verify(commit) ? 0 : 1;
};

process.exitCode = await deploy();
