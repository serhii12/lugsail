import { isUtf8 } from "node:buffer";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type Answers, type Database, type Host, Refusal } from "./answers.ts";
import { withoutPackages } from "./lockfile.ts";
import { keepParts } from "./markers.ts";

// From the root, with forward slashes.
export type Files = ReadonlyMap<string, { readonly bytes: Buffer; readonly mode: number }>;

export const git = (folder: string, ...args: ReadonlyArray<string>): string => {
  // A Git hook sets these, and they would point the command at another repo.
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...env } = process.env;

  return execFileSync("git", args, { cwd: folder, encoding: "utf8", env, stdio: "pipe" });
};

export const readTemplate = (root: string): Files => {
  // Without the first option, Git may write its index again.
  const changes = git(root, "--no-optional-locks", "status", "--porcelain", "--untracked-files=no");

  if (changes !== "") {
    throw new Refusal(`Commit or undo these changes. A project starts from a commit:\n${changes}`);
  }

  const entries = git(root, "ls-files", "--stage", "-z").split("\0").filter(Boolean);

  const files = entries.map((entry) => {
    const [mode = "", path = ""] = entry.split(/ .*?\t/su);

    if (!mode.startsWith("100")) {
      throw new Refusal(`${path} is a link. The template may hold only files.`);
    }

    return [
      path,
      { bytes: readFileSync(join(root, path)), mode: parseInt(mode.slice(3), 8) },
    ] as const;
  });

  return new Map(files);
};

// They speak for the template and its maintainer.
const COMMUNITY =
  /^CODE_OF_CONDUCT\.md$|^\.github\/(?:assets\/|ISSUE_TEMPLATE\/|pull_request_template\.md$)/u;

const isTemplateOnly = (path: string): boolean =>
  COMMUNITY.test(path) ||
  /^\.gitleaksignore$|^init\.sh$|^scripts\/(?:init[./]|tsconfig\.json$)|\/test\/lint\/init[.-]/u.test(
    path,
  );

// In a folder with the name of the part, or in a file such as d1.test.ts or database-d1.md.
export const belongsTo = (path: string, part: Database | Host): boolean =>
  new RegExp(`(?:^|/)${part}/|(?:^|[/.-])${part}[.-][^/]*$`, "u").test(path);

const rename = (text: string, name: string, title: string): string =>
  text
    // Test databases and roles get a long random part, which leaves no room for the name.
    .replaceAll("lugsail_test_", "test_")
    .replaceAll("lugsail_", `${name.replaceAll("-", "_")}_`)
    .replaceAll("Lugsail", title)
    .replaceAll("lugsail", name);

// JSON has no markers, so the lines of a manifest go by their key.
const withoutKeys = (text: string, keys: ReadonlyArray<string>): string =>
  text
    .split("\n")
    .filter((line) => !keys.includes(line.replaceAll(/["' ]|: .*/gu, "")))
    .join("\n")
    .replaceAll(/,(?=\n\s*\})/gu, "");

interface PartList {
  readonly packages: ReadonlyArray<string>;
  // Null for a command of package.json that this host does not have.
  readonly scripts?: Readonly<Record<string, string | null>>;
}

const readList = (template: Files, path: string): PartList =>
  JSON.parse(template.get(path)?.bytes.toString() ?? '{"packages":[]}');

// Neon bills for the time that the database is awake, and a run each minute never lets it sleep.
const withHourlyJobs = (settings: string): string => {
  const hourly = settings.replace(/(?<=\bJOB_SCHEDULE: .* = )"every-minute"/u, '"hourly"');

  if (hourly === settings) {
    throw new Error("apps/app/settings.ts has no JOB_SCHEDULE to set to hourly.");
  }

  return hourly;
};

// The template keeps the root files of a project in this folder.
const ROOT_FOLDER = /^own-server\//u;

export const projectFrom = (template: Files, { name, on, database, host }: Answers): Files => {
  const removed = {
    database: database === "d1" ? "postgres" : "d1",
    host: on === "cloudflare" ? "own-server" : "cloudflare",
  } as const;

  const lists = [
    readList(template, `apps/app/database/${removed.database}/adapter.json`),
    readList(template, `apps/app/hosting/${removed.host}/host.json`),
  ];

  const packages = lists.flatMap((list) => list.packages);

  const scripts = Object.entries(
    readList(template, `apps/app/hosting/${on}/host.json`).scripts ?? {},
  );

  const title = name.replaceAll(/(?:^|-)./gu, (start) => start.replace("-", " ").toUpperCase());

  // The root only passes a command on to the app, so one that the app does not have goes there too.
  const editManifest = (path: string, text: string): string => {
    const gone = scripts.flatMap(([script, command]) => (command === null ? [script] : []));
    let manifest = withoutKeys(text, [...packages, ...gone, "init", "template:check"]);

    for (const [script, command] of scripts) {
      if (command !== null && path === "apps/app/package.json") {
        manifest = manifest.replace(new RegExp(`(?<="${script}": ").*(?=")`, "u"), () => command);
      }
    }

    return manifest
      .replaceAll("./database/postgres/", `./database/${database}/`)
      .replaceAll("hosting/cloudflare/", `hosting/${on}/`);
  };

  const edit = (path: string, bytes: Buffer): Buffer | undefined => {
    // A license says who wrote the code, so its text never changes.
    if (!isUtf8(bytes) || bytes.includes(0) || /(?:LICENSE|NOTICE)[^/]*$/u.test(path)) {
      return bytes;
    }

    let text = keepParts(path, bytes.toString(), [database, on]);

    if (path === "pnpm-lock.yaml") {
      text = withoutPackages(text, packages);
    } else if (/(?:^|\/)(?:package\.json|pnpm-workspace\.yaml)$/u.test(path)) {
      text = editManifest(path, text);
    } else if (path === "apps/app/settings.ts" && host === "neon") {
      text = withHourlyJobs(text);
    }

    return text === "" && bytes.length > 0 ? undefined : Buffer.from(rename(text, name, title));
  };

  // Last, so that they win over a file of the same name for the other host.
  const paths = [...template.keys()].toSorted(
    (a, b) => Number(ROOT_FOLDER.test(a)) - Number(ROOT_FOLDER.test(b)),
  );

  const entries = paths.flatMap((path) => {
    const source = path === "README.md" ? "scripts/init/project-readme.md" : path;
    const file = template.get(source);
    const isGone = [removed.database, removed.host].some((part) => belongsTo(path, part));

    const bytes =
      file === undefined || isGone || isTemplateOnly(path) ? undefined : edit(path, file.bytes);

    const mode = template.get(path)?.mode ?? 0o644;

    return bytes === undefined ? [] : [[path.replace(ROOT_FOLDER, ""), { bytes, mode }] as const];
  });

  return new Map(entries);
};
