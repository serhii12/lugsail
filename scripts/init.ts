import { createInterface } from "node:readline/promises";

import { type Answers, type Ask, readAnswers, readFlags, USAGE } from "./init/answers.ts";
import { type Journal, stage, swapSteps, unfinishedRun } from "./init/apply.ts";
import { projectFiles, refuseOtherFolder } from "./init/folder.ts";
import { nextSteps } from "./init/next-steps.ts";
import { type Plan, planFor } from "./init/plan.ts";
import { Refusal } from "./init/refusal.ts";

const openTerminal = () => {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  const closed = new AbortController();

  // Ctrl-C and Ctrl-D close the input. Without the signal, a question would wait forever.
  lines.once("close", () => closed.abort());

  const ask: Ask = async (question) => {
    try {
      return await lines.question(question, { signal: closed.signal });
    } catch (error) {
      throw closed.signal.aborted ? new Refusal("\nStopped. Nothing changed.") : error;
    }
  };

  return { ask, close: () => lines.close() };
};

type Flags = ReturnType<typeof readFlags>;

const showPlan = ({ name, database }: Answers, plan: Plan, root: string): void => {
  console.log(`\nPlan for ${name} with ${database}, in ${root}:`);

  for (const [path, text] of plan) {
    console.log(`  ${text === undefined ? "delete" : "edit  "}  ${path}`);
  }
};

const confirm = async (ask: Ask | undefined): Promise<void> => {
  const typed = (await ask?.("\nWrite this? [y/N]: ")) ?? "";

  if (!/^\s*y(?:es)?\s*$/iu.test(typed)) {
    throw new Refusal("Nothing changed. Say yes, or pass --yes.");
  }
};

const refuseOtherAnswers = ({ name, database }: Journal, answers: Answers): void => {
  if (name !== answers.name || database !== answers.database) {
    throw new Refusal(
      `An earlier run stopped in the middle. Finish it first: node scripts/init.ts ${name} --db ${database} --yes`,
    );
  }
};

const run = async (flags: Flags, ask: Ask | undefined): Promise<void> => {
  const root = process.cwd();
  const unfinished = unfinishedRun(root);

  if (unfinished === undefined) {
    refuseOtherFolder(root);
  }

  const answers = await readAnswers(flags, ask);
  const plan = unfinished === undefined ? planFor(projectFiles(root), answers) : undefined;

  if (unfinished !== undefined) {
    refuseOtherAnswers(unfinished, answers);
  }

  if (plan !== undefined) {
    showPlan(answers, plan, root);
  }

  if (flags.dryRun) {
    console.log("\nDry run. Nothing changed.");

    return;
  }

  if (plan !== undefined) {
    if (!flags.yes) {
      await confirm(ask);
    }

    stage(root, answers, plan);
  }

  for (const step of swapSteps(root)) {
    step();
  }

  const steps = nextSteps(answers, root).map((step, index) => `  ${index + 1}. ${step}`);

  console.log(`\n${answers.name} is ready. Next:\n${steps.join("\n")}`);
};

try {
  const flags = readFlags(process.argv.slice(2));

  if (flags.help) {
    console.log(USAGE);
  } else {
    const canAsk = process.stdin.isTTY && process.stdout.isTTY && !flags.yes;
    const terminal = canAsk ? openTerminal() : undefined;

    await run(flags, terminal?.ask).finally(() => terminal?.close());
  }
} catch (error) {
  if (!(error instanceof Refusal)) {
    throw error;
  }

  console.error(error.message);
  process.exitCode = 1;
}
