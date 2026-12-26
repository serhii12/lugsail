import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import type { Answers } from "./answers.ts";
import type { Plan } from "./plan.ts";
import { Refusal } from "./refusal.ts";

export interface Journal {
  readonly name: string;
  readonly database: string;
  readonly edits: ReadonlyArray<string>;
  readonly deletions: ReadonlyArray<string>;
}

const isWritable = (path: string): boolean => {
  try {
    accessSync(path, constants.W_OK);

    return true;
  } catch {
    return false;
  }
};

// Beside the project. A rename works on one disk only, so a mounted project keeps it inside.
export const stagingOf = (root: string): string => {
  const parent = dirname(root);
  const isBeside = isWritable(parent) && statSync(parent).dev === statSync(root).dev;

  return isBeside ? join(parent, `.${basename(root)}.init`) : join(root, ".init-unfinished");
};

const journalOf = (root: string): string => join(stagingOf(root), "journal.json");

// Writes every new text next to the project. The journal comes last: with it, a run can finish.
export const stage = (root: string, { name, database }: Answers, plan: Plan): void => {
  const locked = [...plan.keys()].filter(
    (path) => !isWritable(join(root, path)) || !isWritable(dirname(join(root, path))),
  );

  if (locked.length > 0) {
    throw new Refusal(`Nothing changed. These files cannot be written:\n${locked.join("\n")}`);
  }

  const staging = stagingOf(root);
  const paths = [...plan.keys()];
  const edits = paths.filter((path) => plan.get(path) !== undefined);
  const deletions = paths.filter((path) => plan.get(path) === undefined);

  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging);

  for (const [index, path] of edits.entries()) {
    writeFileSync(join(staging, String(index)), plan.get(path) ?? "");
    chmodSync(join(staging, String(index)), statSync(join(root, path)).mode);
  }

  writeFileSync(`${journalOf(root)}.new`, JSON.stringify({ name, database, edits, deletions }));
  renameSync(`${journalOf(root)}.new`, journalOf(root));
};

export const unfinishedRun = (root: string): Journal | undefined =>
  existsSync(journalOf(root)) ? JSON.parse(readFileSync(journalOf(root), "utf8")) : undefined;

const remove = (root: string, path: string): void => {
  rmSync(join(root, path), { force: true });

  for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) {
    if (existsSync(join(root, folder)) && readdirSync(join(root, folder)).length === 0) {
      rmdirSync(join(root, folder));
    }
  }
};

// In one move when nothing else is in the folder, so no part of this script stays behind.
const removeScripts = (root: string, deletions: ReadonlyArray<string>): void => {
  const folder = join(root, "scripts");
  const present = existsSync(folder) ? readdirSync(folder, { recursive: true }).map(String) : [];

  const isGone = (path: string) =>
    deletions.some((gone) => `${gone}/`.startsWith(`scripts/${path}/`));

  if (present.length > 0 && present.every(isGone)) {
    renameSync(folder, join(stagingOf(root), "scripts"));
  } else {
    deletions.forEach((path) => remove(root, path));
  }
};

const isScript = (path: string): boolean => path.startsWith("scripts/");

// Each step is safe to repeat. The new name in the root package.json says that the project is set up.
export const swapSteps = (root: string): ReadonlyArray<() => void> => {
  const { edits = [], deletions = [] } = unfinishedRun(root) ?? {};
  const staging = stagingOf(root);

  const swap = (path: string) => () => {
    const staged = join(staging, String(edits.indexOf(path)));

    if (existsSync(staged)) {
      renameSync(staged, join(root, path));
    }
  };

  return [
    ...edits.filter((path) => path !== "package.json").map(swap),
    ...deletions.filter((path) => !isScript(path)).map((path) => () => remove(root, path)),
    swap("package.json"),
    () => removeScripts(root, deletions.filter(isScript)),
    () => rmSync(staging, { recursive: true, force: true }),
  ];
};
