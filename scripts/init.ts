import { join } from "node:path";
import { createInterface } from "node:readline/promises";

import { type Ask, readAnswers, readFlags, USAGE } from "./init/answers.ts";
import { applyPlan } from "./init/apply.ts";
import { readFiles } from "./init/files.ts";
import { hasGit, refuseUnfitFolder } from "./init/folder.ts";
import { nextSteps, thisMachine } from "./init/next-steps.ts";
import { describePlan, planFor } from "./init/plan.ts";
import { Refusal } from "./init/refusal.ts";

const ROOT = join(import.meta.dirname, "..");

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

const confirm = async (ask: Ask | undefined): Promise<void> => {
  if (ask === undefined) {
    throw new Refusal("Missing --yes. With no terminal, nobody can say yes to the plan.");
  }

  const typed = await ask("\nWrite this? [y/N]: ");

  if (!/^\s*y(?:es)?\s*$/iu.test(typed)) {
    throw new Refusal("Stopped. Nothing changed.");
  }
};

const run = async (ask: Ask | undefined): Promise<void> => {
  const flags = readFlags(process.argv.slice(2));

  if (flags.help) {
    console.log(USAGE);

    return;
  }

  refuseUnfitFolder(ROOT);

  const answers = await readAnswers(flags, ask);
  const files = readFiles(ROOT);
  const plan = planFor(files, answers);

  console.log(`\nPlan for ${answers.name} with ${answers.database}:`);
  console.log(describePlan(files, plan).join("\n"));

  if (flags.dryRun) {
    console.log("\nDry run. Nothing changed.");

    return;
  }

  if (!flags.yes) {
    await confirm(ask);
  }

  applyPlan(ROOT, plan);

  const steps = nextSteps(answers, thisMachine(hasGit(ROOT)));

  console.log(`\n${answers.name} is ready. Next:`);
  console.log(steps.map((step, index) => `  ${index + 1}. ${step}`).join("\n"));
};

const terminal = process.stdin.isTTY && process.stdout.isTTY ? openTerminal() : undefined;

try {
  await run(terminal?.ask);
} catch (error) {
  if (!(error instanceof Refusal)) {
    throw error;
  }

  console.error(error.message);
  process.exitCode = 1;
} finally {
  terminal?.close();
}
