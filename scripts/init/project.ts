import { isUtf8 } from "node:buffer";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type Answers, type Database, Refusal } from "./answers.ts";
import { withoutPackages } from "./lockfile.ts";
import { keepPart } from "./markers.ts";

// Paths from the root, with forward slashes.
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

const isTemplateOnly = (path: string): boolean =>
  /^\.gitleaksignore$|^scripts\/(?:init[./]|tsconfig\.json$)|\/test\/lint\/init[.-]/u.test(path);

// In a folder with the name of the part, or in a file such as d1.test.ts or database-d1.md.
export const belongsTo = (path: string, part: Database | "own-server"): boolean =>
  new RegExp(`(?:^|/)${part}/|(?:^|[/.-])${part}[.-][^/]*$`, "u").test(path);

const rename = (text: string, name: string, title: string): string =>
  text
    // Test databases and roles get a long random part, which leaves no room for the name.
    .replaceAll("lugsail_test_", "test_")
    .replaceAll("lugsail_", `${name.replaceAll("-", "_")}_`)
    .replaceAll("Lugsail", title)
    .replaceAll("lugsail", name);

// The lines of a manifest go by their key, because JSON has no markers.
const withoutKeys = (text: string, keys: ReadonlyArray<string>): string =>
  text
    .split("\n")
    .filter((line) => !keys.includes(line.replaceAll(/["' ]|: .*/gu, "")))
    .join("\n")
    .replaceAll(/,(?=\n\s*\})/gu, "");

export const projectFrom = (template: Files, { name, database }: Answers): Files => {
  const removed = database === "d1" ? "postgres" : "d1";

  const packages: ReadonlyArray<string> = [
    `apps/app/database/${removed}/adapter.json`,
    "apps/app/hosting/own-server/host.json",
  ].flatMap((path) => JSON.parse(template.get(path)?.bytes.toString() ?? "{}").packages);

  const title = name.replaceAll(/(?:^|-)./gu, (start) => start.replace("-", " ").toUpperCase());

  const edit = (path: string, bytes: Buffer): Buffer | undefined => {
    // A license says who wrote the code, so its text never changes.
    if (!isUtf8(bytes) || bytes.includes(0) || /(?:LICENSE|NOTICE)[^/]*$/u.test(path)) {
      return bytes;
    }

    let text = keepPart(path, bytes.toString(), database);

    if (path === "pnpm-lock.yaml") {
      text = withoutPackages(text, packages);
    } else if (/(?:^|\/)(?:package\.json|pnpm-workspace\.yaml)$/u.test(path)) {
      text = withoutKeys(text, [...packages, "init", "template:check"]);
      text = text.replace("./database/postgres/", `./database/${database}/`);
    }

    // A file that was one block for another part has nothing left.
    return text === "" && bytes.length > 0 ? undefined : Buffer.from(rename(text, name, title));
  };

  const entries = [...template].flatMap(([path, file]) => {
    const source = path === "README.md" ? "scripts/init/project-readme.md" : path;

    const isGone =
      isTemplateOnly(path) || belongsTo(path, removed) || belongsTo(path, "own-server");

    const bytes = isGone ? undefined : edit(path, (template.get(source) ?? file).bytes);

    return bytes === undefined ? [] : [[path, { bytes, mode: file.mode }] as const];
  });

  return new Map(entries);
};
