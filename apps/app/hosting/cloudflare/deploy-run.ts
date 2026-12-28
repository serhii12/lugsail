import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { askPerson, askSecret } from "../ask.ts";
import type { Released, Runner, Step, Values } from "../deploy.ts";
import { APP_DIR, childEnv, isPipeline, runCf } from "./cf.ts";
import { questionAfter, questionToMake } from "./deploy-question.ts";
import { describeRelease, describeStep, LOOK_FIRST, refusalOf } from "./deploy-report.ts";
import {
  hasSavedId,
  hostnames,
  printWith,
  target,
  typedSecret,
  valuesOf,
} from "./deploy-target.ts";

// `vp run deploy`: deploys the commit that is checked out. The pipeline runs it too, and names the commit
// that it means.
const values = valuesOf(process.env);

const runner: Runner = isPipeline(process.env) ? "pipeline" : "person";

type Provision = Extract<Step, { kind: "provision" }>;

const {
  values: { yes },
  positionals: [named],
} = parseArgs({
  allowPositionals: true,
  options: { yes: { type: "boolean", default: false } },
});

const git = (...args: ReadonlyArray<string>): string =>
  execFileSync("git", args, { cwd: APP_DIR, encoding: "utf8", env: childEnv({}) }).trim();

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

  const answer = await askPerson(question, process.stdout);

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

  if (named !== undefined && named !== commit) {
    console.error(`Commit ${commit} is checked out, and not ${named}. Nothing was deployed.`);

    return undefined;
  }

  if (!(await hasSavedId())) {
    console.error("The ID in made.json changed while this ran. Run it again.");

    return undefined;
  }

  return commit;
};

// The values with what only a person knows, if the make step needs it. Undefined when nobody typed it.
const withTyped = async (): Promise<Values | undefined> => {
  if (typedSecret === undefined) {
    return values;
  }

  const typed = await askSecret(typedSecret.question, process.stdout);

  return typed === undefined || typed.trim() === ""
    ? undefined
    : { ...values, [typedSecret.name]: typed };
};

// A new database costs money and stays, so --yes does not answer this. False when nobody was there.
const isMakeAnswered = async (commit: string, missing: Provision): Promise<boolean> => {
  const answer = await askPerson(questionToMake(missing), process.stdout);

  if (answer === undefined) {
    console.error("\nNobody answered. --yes is only for a release: a person must say yes to this.");
  }

  if (answer?.trim() !== "yes" || !isStill(commit)) {
    console.error("Nothing was deployed.");

    return answer !== undefined;
  }

  const all = await withTyped();

  if (all === undefined) {
    console.error("\nNothing was typed, so nothing was made. Nothing was deployed.");

    return false;
  }

  // The second question can wait for long too.
  if (isStill(commit)) {
    console.log(describeRelease(await target.release(commit, all, runner)));
  } else {
    console.error("Nothing was deployed.");
  }

  return true;
};

// 0 when every step went well and the new version answers. 2 when a database is missing and nobody was
// there to say yes, as in the pipeline.
type ExitCode = 0 | 1 | 2;

const finish = (released: Released, commit: string): ExitCode => {
  if (released.kind === "uncertain") {
    // Only to show which version answers. It says nothing about the step that failed.
    verify(commit);
    console.error(LOOK_FIRST);

    return 1;
  }

  if (released.kind === "needs-a-person") {
    return 2;
  }

  return released.kind === "released" && verify(commit) ? 0 : 1;
};

const deploy = async (): Promise<ExitCode> => {
  const plan = await target.plan(values);

  for (const note of plan.notes) {
    console.log(note);
  }

  const refusal = refusalOf(plan, runner);

  if (refusal !== undefined) {
    console.error(refusal);

    // With no problem, the only thing in the way is a step for a person.
    return plan.problems.length === 0 ? 2 : 1;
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

  if (runner === "person") {
    console.log(
      "While DEPLOY_ENABLED is true on GitHub, the pipeline deploys. Then push to main, and do not deploy from here: two deploys at once can cross.",
    );
  }

  // Built before the migrations, so a build that fails changes nothing.
  if (!(await isBuilt(commit, questionAfter(plan.notes, hostnames)))) {
    console.error("Nothing was deployed.");

    return 1;
  }

  const released = await target.release(commit, values, runner);

  console.log(describeRelease(released));

  return finish(released, commit);
};

process.exitCode = await deploy();
