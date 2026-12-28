import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { Option, Schema } from "effect";

import { orderProblems } from "../database/migration-order.ts";

type Hashes = ReadonlyMap<string, string>;

interface Comparison {
  // The commit that the files were compared with. Null when there is none, as in a new project.
  readonly base: string | null;
  readonly problems: ReadonlyArray<string>;
}

class GitFailed extends Error {
  override readonly name = "GitFailed";
}

// A deploy runs this with its secrets around it, and Git needs none of them.
const GIT_ENV = Object.fromEntries(
  ["PATH", "HOME", "XDG_CONFIG_HOME"].map((name) => [name, process.env[name]]),
);

const run = (folder: string, args: ReadonlyArray<string>) => {
  const { status, stdout, stderr, error } = spawnSync("git", args, {
    cwd: folder,
    encoding: "utf8",
    env: GIT_ENV,
  });

  const failure = `"git ${args.join(" ")}" failed, so the older files were not compared. ${error?.message ?? stderr.trim()}`;

  return { status, stdout, failure };
};

const git = (folder: string, ...args: ReadonlyArray<string>): string => {
  const { status, stdout, failure } = run(folder, args);

  if (status !== 0) {
    throw new GitFailed(failure);
  }

  return stdout;
};

// For a command that says "there is none" with status 1.
const findCommit = (folder: string, ...args: ReadonlyArray<string>): Option.Option<string> => {
  const { status, stdout, failure } = run(folder, args);

  if (status !== 0 && status !== 1) {
    throw new GitFailed(failure);
  }

  return status === 0 ? Option.some(stdout.trim()) : Option.none();
};

const commitOf = (folder: string, name: string): Option.Option<string> =>
  findCommit(folder, "rev-parse", "--verify", "--quiet", `${name}^{commit}`);

const decodePush = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ before: Schema.String })),
);

// After a push, origin/main is the pushed commit, so only the event knows the one before.
const namesOfBase = (env: NodeJS.ProcessEnv): ReadonlyArray<string> => {
  if (env["GITHUB_BASE_REF"]) {
    return [`origin/${env["GITHUB_BASE_REF"]}`];
  }

  if (env["GITHUB_EVENT_NAME"] === "push" && env["GITHUB_EVENT_PATH"]) {
    return [decodePush(readFileSync(env["GITHUB_EVENT_PATH"], "utf8")).before];
  }

  return ["origin/HEAD", "origin/main"];
};

const NO_COMMIT = /^0+$/u;

const hashesAt = (folder: string, commit: string): Hashes =>
  new Map(
    git(folder, "ls-tree", "-r", "-z", commit, "--", ".")
      .split("\0")
      .filter(Boolean)
      .map((line) => {
        const [entry = "", path = ""] = line.split("\t");

        return [path, entry.split(" ")[2] ?? ""] as const;
      }),
  );

// Git's own hash, so that a checkout with other line ends counts as the same file.
const hashesNow = (folder: string, paths: ReadonlyArray<string>): Hashes =>
  new Map(paths.map((path) => [path, git(folder, "hash-object", "--", path).trim()]));

const folderOf = (path: string): string => path.slice(0, path.indexOf("/") + 1);

const historyProblems = (base: Hashes, start: Hashes, now: Hashes): ReadonlyArray<string> => {
  const added = [...now.keys()].filter((path) => !base.has(path));

  const kept = [...base].flatMap(([path, hash]) => {
    if (!now.has(path)) {
      return start.has(path) ? [`${path} is gone, but it may have run already. Put it back.`] : [];
    }

    return now.get(path) === hash
      ? []
      : [
          `${path} changed, but it may have run already. Undo the edit, and put the change in a new file.`,
        ];
  });

  const late = [...new Set(added.map(folderOf))].flatMap((database) => {
    const names = (paths: Iterable<string>) =>
      [...paths].flatMap((path) =>
        folderOf(path) === database ? [path.slice(database.length)] : [],
      );

    return orderProblems(names(base.keys()), names(added)).map((problem) => database + problem);
  });

  return [...kept, ...late];
};

const compare = (
  folder: string,
  paths: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
): Comparison => {
  const names = git(folder, "remote").split("\n").includes("origin") ? namesOfBase(env) : [];
  const [base] = names.flatMap((name) => Option.toArray(commitOf(folder, name)));

  if (base === undefined) {
    const isLost = env["GITHUB_ACTIONS"] === "true" && names.some((name) => !NO_COMMIT.test(name));

    return {
      base: null,
      problems: isLost
        ? [
            `Git does not have ${names.join(" or ")} to compare with. Check out with fetch-depth: 0.`,
          ]
        : [],
    };
  }

  const start = Option.getOrElse(findCommit(folder, "merge-base", base, "HEAD"), () => base);

  return {
    base,
    problems: historyProblems(
      hashesAt(folder, base),
      hashesAt(folder, start),
      hashesNow(folder, paths),
    ),
  };
};

// A file on the base branch may have run in production. So it stays as it is, and a new one comes last.
export const compareWithBase = (
  folder: string,
  paths: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
): Comparison => {
  try {
    return compare(folder, paths, env);
  } catch (error) {
    if (error instanceof GitFailed) {
      return { base: null, problems: [error.message] };
    }

    throw error;
  }
};
