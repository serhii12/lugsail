import type { Answers, Database } from "./answers.ts";
import type { Files } from "./folder.ts";
import { withoutPackages } from "./lockfile.ts";
import { keepParts } from "./markers.ts";
import { Refusal } from "./refusal.ts";

// The new text of each file that changes. A file with no text goes away.
export type Plan = ReadonlyMap<string, string | undefined>;

export const PROJECT_README = "scripts/init/project-readme.md";

const isTemplateOnly = (path: string): boolean =>
  /^scripts\/init(?:\.ts$|\/)|\/test\/lint\/init[.-]/u.test(path);

// A license says who wrote the code, so its text never changes.
const isLicense = (path: string): boolean => /(?:^|\/)(?:LICENSE|NOTICE)[^/]*$/u.test(path);

// In a folder with the name of the database, or in a file such as d1.test.ts or database-d1.md.
export const belongsTo = (path: string, database: Database): boolean => {
  const folders = path.split("/");
  const file = folders.pop() ?? "";

  return folders.includes(database) || file.split(/[.-]/u).includes(database);
};

const titleOf = (name: string): string =>
  name.replaceAll(/(?:^|-)(.)/gu, (match, first: string) =>
    match.replace("-", " ").replace(first, first.toUpperCase()),
  );

const rename = (text: string, name: string): string =>
  text
    // Test databases and roles get a long random part, which leaves no room for the name.
    .replaceAll("lugsail_test_", "test_")
    .replaceAll("lugsail_", `${name.replaceAll("-", "_")}_`)
    .replaceAll("Lugsail", titleOf(name))
    .replaceAll("lugsail", name);

const isLineOf = (names: ReadonlyArray<string>) => (line: string) =>
  names.some((name) => line.trim().replaceAll(/["']/gu, "").startsWith(`${name}: `));

// JSON has no comments, so the lines of a manifest go by their name.
const editManifest = (text: string, names: ReadonlyArray<string>, database: Database): string =>
  text
    .split("\n")
    .filter((line) => !isLineOf([...names, "init", "template:check"])(line))
    .join("\n")
    .replaceAll(/,(?=\n\s*\})/gu, "")
    .replace(/(?<="#database\/\*": "\.\/database\/)\w+/u, database);

const packagesOf = (files: Files, database: Database): ReadonlyArray<string> => {
  const path = `apps/app/database/${database}/adapter.json`;
  const { packages } = Object(JSON.parse(files.get(path) ?? "null"));

  if (!Array.isArray(packages)) {
    throw new Refusal(`${path} must list the packages of the adapter.`);
  }

  return packages;
};

export const planFor = (files: Files, { name, database }: Answers): Plan => {
  const removed = database === "d1" ? "postgres" : "d1";
  const packages = packagesOf(files, removed);
  const parts = { postgres: database === "postgres", d1: database === "d1", template: false };

  const editByKind = (path: string, text: string): string => {
    if (path === "pnpm-lock.yaml") {
      return withoutPackages(text, packages);
    }

    if (path === "pnpm-workspace.yaml") {
      const isGone = isLineOf(packages);

      return text
        .split("\n")
        .filter((line) => !isGone(line))
        .join("\n");
    }

    return path.endsWith("package.json") ? editManifest(text, packages, database) : text;
  };

  const next = (path: string, original: string): string | undefined => {
    if (isTemplateOnly(path) || belongsTo(path, removed)) {
      return undefined;
    }

    const source = path === "README.md" ? (files.get(PROJECT_README) ?? original) : original;
    const text = keepParts(path, source, parts);

    return text === "" && source !== "" ? undefined : rename(editByKind(path, text), name);
  };

  const plan = new Map<string, string | undefined>();

  for (const [path, text] of files) {
    const changed = isLicense(path) ? text : next(path, text);

    if (changed !== text) {
      plan.set(path, changed);
    }
  }

  return plan;
};
