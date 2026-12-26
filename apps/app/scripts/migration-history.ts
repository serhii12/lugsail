import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { Option, Schema } from "effect";

import { orderProblems } from "../database/migration-order.ts";
import { migrationPaths } from "./migration-files.ts";

type Hashes = ReadonlyMap<string, string>;

interface Comparison {
  // The commit that the files were compared with. Null when there is none, as in a new project.
  readonly base: string | null;
  readonly problems: ReadonlyArray<string>;
}

const git = (folder: string, ...args: ReadonlyArray<string>): Option.Option<string> => {
  try {
    return Option.some(execFileSync("git", args, { cwd: folder, encoding: "utf8", stdio: "pipe" }));
  } catch {
    return Option.none();
  }
};

const commitOf = (folder: string, name: string): Option.Option<string> =>
  Option.map(git(folder, "rev-parse", "--verify", "--quiet", `${name}^{commit}`), (id) =>
    id.trim(),
  );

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

const hashesAt = (folder: string, commit: string): Hashes => {
  const listing = Option.getOrElse(git(folder, "ls-tree", "-r", "-z", commit, "--", "."), () => "");

  return new Map(
    listing
      .split("\0")
      .filter(Boolean)
      .map((line) => {
        const [entry = "", path = ""] = line.split("\t");

        return [path, entry.split(" ")[2] ?? ""] as const;
      }),
  );
};

// Git's own hash, so that a checkout with other line ends counts as the same file.
const hashesNow = (folder: string): Hashes =>
  new Map(
    migrationPaths(folder).map((path) => [
      path,
      Option.getOrElse(git(folder, "hash-object", "--", path), () => "").trim(),
    ]),
  );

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

// A file on the base branch may have run in production. So it stays as it is, and a new one comes last.
export const compareWithBase = (folder: string, env: NodeJS.ProcessEnv): Comparison => {
  const remotes = Option.getOrElse(git(folder, "remote"), () => "").split("\n");
  const names = remotes.includes("origin") ? namesOfBase(env) : [];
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

  const start = Option.getOrElse(git(folder, "merge-base", base, "HEAD"), () => base).trim();

  return {
    base,
    problems: historyProblems(hashesAt(folder, base), hashesAt(folder, start), hashesNow(folder)),
  };
};
