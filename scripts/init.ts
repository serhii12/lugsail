import fs from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";

import { type Answers, type Ask, readAnswers, readFlags, Refusal, USAGE } from "./init/answers.ts";
import { type Files, git, projectFrom, readTemplate } from "./init/project.ts";

const TEMPLATE = fs.realpathSync.native(join(import.meta.dirname, ".."));

const targetOf = (path: string): string => {
  const target = join(fs.realpathSync.native(dirname(path)), basename(path));

  if (relative(TEMPLATE, target).split(sep)[0] !== "..") {
    throw new Refusal(`${target} is inside the template. Pick a folder outside of it with --to.`);
  }

  const entry = fs.lstatSync(target, { throwIfNoEntry: false });

  if (entry !== undefined && (!entry.isDirectory() || fs.readdirSync(target).length > 0)) {
    throw new Refusal(`${target} is not an empty folder. Remove it, or pick another with --to.`);
  }

  return target;
};

// Somebody else put something in the folder, or removed it.
const LEFT_ALONE: ReadonlySet<string> = new Set(["ENOENT", "ENOTEMPTY", "EEXIST"]);

// Never fails, so that the rest is removed too and a person sees the error that came first.
const tryRemove = (path: string, remove: (path: string) => void): void => {
  try {
    remove(path);
  } catch (error) {
    if (!LEFT_ALONE.has(Object(error).code)) {
      console.error(`Could not remove ${path}`);
    }
  }
};

// Remembers each path that it makes, so that a run that breaks off removes these and no others.
const recorder = () => {
  const made: Array<{ readonly path: string; readonly remove: (path: string) => void }> = [];

  const folder = (path: string): void => {
    if (!fs.existsSync(path)) {
      fs.mkdirSync(path);
      // Only when it is empty.
      made.push({ path, remove: (each) => fs.rmdirSync(each) });
    }
  };

  return {
    folder,
    // Fails when the file is there.
    file: (path: string, bytes: Uint8Array, mode: number): void => {
      const file = fs.openSync(path, "wx", mode);

      made.push({ path, remove: (each) => fs.rmSync(each) });

      try {
        fs.writeFileSync(file, bytes);
      } finally {
        fs.closeSync(file);
      }
    },
    // The last one first.
    undo: (): void => {
      for (const { path, remove } of made.toReversed()) {
        tryRemove(path, remove);
      }
    },
  };
};

const write = (target: string, files: Files): void => {
  const { folder, file, undo } = recorder();
  const repo = join(target, ".git");
  let makesRepo = false;

  try {
    folder(target);

    for (const [path, { bytes, mode }] of files) {
      const names = path.split("/");

      for (const depth of names.keys()) {
        folder(join(target, ...names.slice(0, depth)));
      }

      file(join(target, path), bytes, mode);
    }

    makesRepo = !fs.existsSync(repo);
    git(target, "init", "--quiet");
  } catch (error) {
    if (makesRepo) {
      tryRemove(repo, (path) => fs.rmSync(path, { recursive: true, force: true }));
    }

    undo();

    throw error;
  }
};

const nextSteps = ({ on, database, host }: Answers, target: string): string => {
  const postgres = database === "postgres";
  const needsHost = postgres && on === "cloudflare";

  return `
Done. It is a new Git repo with no commit yet. Next:
  cd ${target}
  mise install && vp install (with no mise, https://mise.jdx.dev: pnpm install)
  ${postgres ? "docker compose up -d --wait (needs Docker)\n  " : ""}vp run check (with no mise: pnpm exec vp run check)
To deploy, ${needsHost ? `get a Postgres database${host === "later" ? "" : ` at ${host}`} and ` : ""}follow docs/deploy.md`;
};

const run = async (flags: ReturnType<typeof readFlags>, ask?: Ask): Promise<void> => {
  const template = readTemplate(TEMPLATE);
  const answers = await readAnswers(flags, ask);
  const target = targetOf(resolve(answers.to ?? join(TEMPLATE, "..", answers.name)));
  const files = projectFrom(template, answers);

  console.log(
    `\n${answers.name} on ${answers.on} with ${answers.database}: ${files.size} files to ${target}`,
  );

  if (flags["dry-run"]) {
    console.log(`${[...files.keys()].join("\n")}\n\nDry run. Nothing was written.`);
  } else if (flags.yes || /^\s*y(?:es)?\s*$/iu.test((await ask?.("Write them? [y/N]: ")) ?? "")) {
    write(target, files);
    console.log(nextSteps(answers, target));
  } else {
    throw new Refusal("Nothing was written. Say yes, or pass --yes.");
  }
};

const { stdin: input, stdout: output } = process;
let terminal: Interface | undefined;

process.exitCode = 1;

try {
  const flags = readFlags(process.argv.slice(2));

  if (input.isTTY && output.isTTY && !flags.yes && !flags.help) {
    terminal = createInterface({ input, output });
    // Ctrl-C and Ctrl-D close it. Without this, a question would wait forever.
    terminal.once("close", () => process.exit());
  }

  await (flags.help ? console.log(USAGE) : run(flags, terminal?.question.bind(terminal)));
  process.exitCode = 0;
} catch (error) {
  // An error with a code or a status comes from the system, a flag or Git, and says enough.
  const isPlain = error instanceof Refusal || "code" in Object(error) || "status" in Object(error);

  console.error(isPlain ? Object(error).message : error);
} finally {
  terminal?.close();
}
