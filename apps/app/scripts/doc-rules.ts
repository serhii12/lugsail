import { posix } from "node:path";

// The text of each file of the repo, by its path from the root.
export type Files = ReadonlyMap<string, string>;

const LINK = /\]\((?![a-z]+:|#)([^)#\s]+)/gu;
const FENCE = /^[ \t]*```(\w*)\n([^]*?)^[ \t]*```$/gmu;
const INLINE = /`([^`\n]+)`/gu;

const PATH =
  /^(?:(?:apps|database|docs|e2e|migrations|packages|scripts|src|test|tools)\/.*|.+\/|.{2,}\.(?:css|html|json|md|sql|toml|tsx?|ya?ml))$/u;

// A hole to fill in, a pattern, an address of the app or of the web, or an option.
const NO_PATH = /[<>*:@${}]|^[/-]/u;

const NAME = /^\w+(?:\.\w+)*$/u;

// startJob, JobWake or read_order. A plain word can mean anything.
const JOINED = /[a-z\d]_?[A-Z]|[a-z\d]_[a-z\d]/u;

// Names of other products. Another way is to link the name to the page that explains it.
const OUTSIDE = /^(?:client_secret_basic|version_id|\w+_superuser)$/u;

const WEB_LINK = /\[[^\]]*\]\(https?:[^)]*\)/gu;

const RUN = /\bvp run(?: --?\w[\w-]*)* ([@\w][\w@/:#-]*)/gu;
const EXEC = /\b(?:vp|pnpm) exec (\w[\w-]*)/gu;
const VP = /\bvp ([a-z]+)/gu;

const VP_COMMANDS = new Set([
  "add",
  "check",
  "exec",
  "fmt",
  "install",
  "lint",
  "pm",
  "run",
  "test",
]);

// A name that is planned stands beside this mark. Without the mark, it has to exist.
const PLANNED = /lands with payments part 2/iu;

// Vendored docs name files of the project that they come from, and a post links to addresses.
const isDoc = (path: string): boolean =>
  /\.md$|(?:^|\/)llms\.txt$/u.test(path) && !/\/(?:vendor|content)\//u.test(path);

// What an owner looks for in a bad moment, so no edit may drop a part.
const PARTS: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  [
    "docs/operations.md",
    [
      "## Rotate a secret",
      "## A secret leaked",
      "## A person asks what you hold on them",
      "## I paid and got nothing",
      "## Restore drill record",
    ],
  ],
]);

const missingParts = (doc: string, text: string): ReadonlyArray<string> => {
  const lines = new Set(text.split("\n"));

  return (PARTS.get(doc) ?? []).filter((part) => !lines.has(part));
};

const groups = (text: string, pattern: RegExp): ReadonlyArray<string> =>
  [...text.matchAll(pattern)].flatMap(([, found = ""]) => (found === "" ? [] : [found]));

// Each paragraph and each item of a list.
const blocksOf = (text: string): ReadonlyArray<string> =>
  text.split(/\n\s*\n|\n(?=\s*(?:-|\d+\.) )/u).filter((block) => !PLANNED.test(block));

const shellLines = (text: string): ReadonlyArray<string> =>
  [...text.matchAll(FENCE)].flatMap(([, language, body = ""]) =>
    language === "sh" ? body.split("\n") : [],
  );

const inlineCode = (text: string): ReadonlyArray<string> =>
  blocksOf(text.replaceAll(FENCE, "").replaceAll(WEB_LINK, "")).flatMap((block) =>
    groups(block, INLINE),
  );

interface Repo {
  readonly hasPath: (path: string) => boolean;
  // In code, docs often leave out the start of a path.
  readonly hasPart: (path: string) => boolean;
  readonly hasTask: (task: string) => boolean;
  readonly words: ReadonlySet<string>;
}

const readRepo = (files: Files): Repo => {
  const paths = [...files.keys()];

  const manifests = [...files].flatMap(([path, text]) =>
    /(?:^|\/)package\.json$/u.test(path) ? [JSON.parse(text)] : [],
  );

  const root = JSON.parse(files.get("package.json") ?? "{}");
  const config = files.get("vite.config.ts") ?? "";

  const tasks = new Set([
    ...groups(config.slice(config.indexOf("tasks: {")), /^\s*"([\w:-]+)": /gmu),
    ...manifests.flatMap(({ name, scripts = {} }) =>
      Object.keys(scripts).flatMap((script) => [script, `${name}#${script}`]),
    ),
  ]);

  const code = [...files].filter(([path]) => !isDoc(path) && !/doc-rules|pnpm-lock/u.test(path));

  return {
    hasPath: (path) => paths.some((each) => `${each}/`.startsWith(`${path}/`)),
    hasPart: (path) => {
      // The first command of the README runs outside the repo.
      const part = path.startsWith(`${root.name}/`) ? path.slice(root.name.length + 1) : path;

      return paths.some((each) => `/${each}/`.includes(`/${part}/`));
    },
    hasTask: (task) => tasks.has(task),
    words: new Set(code.flatMap(([, text]) => text.match(/\w+/gu) ?? [])),
  };
};

const deadCommands = (
  code: string,
  { hasTask }: Repo,
  programs: ReadonlySet<string>,
): ReadonlyArray<string> => [
  ...groups(code, RUN).flatMap((task) => (hasTask(task) ? [] : [`vp run ${task}`])),
  ...groups(code, EXEC).flatMap((name) =>
    name === "vp" || programs.has(name) ? [] : [`vp exec ${name}`],
  ),
  ...groups(code, VP).flatMap((name) => (VP_COMMANDS.has(name) ? [] : [`vp ${name}`])),
];

const deadPaths = (code: string, { hasPart }: Repo): ReadonlyArray<string> =>
  code
    .split(/\s+/u)
    .map((word) => word.replaceAll(/^["']|["']$/gu, ""))
    .filter(
      (word) =>
        PATH.test(word) &&
        !NO_PATH.test(word) &&
        !hasPart(word.replace(/^\.\//u, "").replace(/\/$/u, "")),
    );

const deadNames = (code: string, { words }: Repo): ReadonlyArray<string> => {
  const name = code.replace(/\(\)$/u, "");

  return NAME.test(name) &&
    JOINED.test(name) &&
    !PATH.test(name) &&
    !OUTSIDE.test(name) &&
    name.split(".").some((part) => !words.has(part))
    ? [name]
    : [];
};

// Each link, path, command and name in code that a doc gives, and that does not exist. Also each part that
// a guide must have, and has not. `programs` are the ones that `vp exec` finds.
export const docProblems = (files: Files, programs: ReadonlySet<string>): ReadonlyArray<string> => {
  const repo = readRepo(files);

  return [...files].flatMap(([doc, text]) => {
    if (!isDoc(doc)) {
      return [];
    }

    const links = groups(text, LINK).filter(
      (link) => !repo.hasPath(posix.join(posix.dirname(doc), link).replace(/\/$/u, "")),
    );

    const inline = inlineCode(text);
    const code = [...inline, ...shellLines(text)];

    const dead = [
      ...missingParts(doc, text),
      ...links,
      ...code.flatMap((each) => deadPaths(each, repo)),
      ...code.flatMap((each) => deadCommands(each, repo, programs)),
      ...inline.flatMap((each) => deadNames(each, repo)),
    ];

    return [...new Set(dead)].map((what) => `${doc}: ${what}`);
  });
};
