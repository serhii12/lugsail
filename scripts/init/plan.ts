import type { Answers } from "./answers.ts";
import { belongsTo, editMixed, names, otherThan, unusedPackages } from "./databases.ts";
import type { Files } from "./files.ts";
import { withoutSections, withoutUnits } from "./markdown.ts";
import { withoutEntries, withoutJob } from "./yaml.ts";

export interface Plan {
  // The new text of each file that changes.
  readonly edits: Files;
  readonly deletions: ReadonlyArray<string>;
}

const PROJECT_README = "scripts/init/project-readme.md";
const SCRIPTS_CONFIG = "scripts/tsconfig.json";
const TEMPLATE_HEADING = /^#+ Starting a project from this template$/u;
const TEMPLATE_JOB = "template";
const WORKFLOW = /^\.github\/workflows\/.*\.ya?ml$/u;

const isTemplateOnly = (path: string): boolean =>
  /^scripts\/init(?:\.ts$|\/)/u.test(path) || /\/test\/lint\/init[.-][^/]*$/u.test(path);

// A license says who wrote the code, so its text never changes.
const isLicense = (path: string): boolean => /(?:^|\/)(?:LICENSE|NOTICE)[^/]*$/u.test(path);

const titleOf = (name: string): string =>
  name
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

const renamed = (text: string, name: string): string =>
  text
    // Test databases and roles get a long random part, which leaves no room for the name.
    .replaceAll("lugsail_test_", "test_")
    .replaceAll("lugsail_", `${name.replaceAll("-", "_")}_`)
    .replaceAll("Lugsail", titleOf(name))
    .replaceAll("lugsail", name);

// Removes the lines of these packages, and the scripts that start this one.
const editManifest = (text: string, packages: ReadonlyArray<string>): string =>
  text
    .split("\n")
    .filter((line) => !packages.some((name) => line.trim().startsWith(`"${name}": "`)))
    .filter((line) => !/^\s*"[^"]+": "[^"]*\bscripts\/init\b/u.test(line))
    .join("\n")
    .replaceAll(/,(?=\n\s*\})/gu, "");

const edited = (
  path: string,
  text: string,
  { database }: Answers,
  packages: ReadonlyArray<string>,
): string => {
  const removed = otherThan(database);
  const isForeign = (part: string) => names(part, removed) && !names(part, database);

  if (path.endsWith(".md")) {
    const project = withoutSections(text, (line) => TEMPLATE_HEADING.test(line));

    return withoutUnits(project, isForeign);
  }

  if (WORKFLOW.test(path)) {
    // A comment about both databases explains nothing once one is gone.
    return withoutEntries(
      withoutJob(text, TEMPLATE_JOB),
      (part) => isForeign(part) || (part.trimStart().startsWith("#") && names(part, removed)),
    );
  }

  if (path === "pnpm-workspace.yaml") {
    return withoutEntries(text, (line) => packages.some((name) => line.includes(name)));
  }

  const single = editMixed(path, text, database);

  return path.endsWith("package.json") ? editManifest(single, packages) : single;
};

export const planFor = (files: Files, answers: Answers): Plan => {
  const removed = otherThan(answers.database);
  const readme = files.get(PROJECT_README);

  if (readme === undefined) {
    throw new Error(`${PROJECT_README} is missing.`);
  }

  const foreign = new Map([...files].filter(([path]) => belongsTo(path, removed)));
  const deletions = [...files.keys()].filter((path) => isTemplateOnly(path) || foreign.has(path));

  const scripts = [...files.keys()].filter((path) => path.startsWith("scripts/"));

  if (scripts.every((path) => path === SCRIPTS_CONFIG || deletions.includes(path))) {
    deletions.push(...scripts.filter((path) => path === SCRIPTS_CONFIG));
  }

  const kept = new Map([...files].filter(([path]) => !deletions.includes(path)));

  kept.set("README.md", readme);

  const packages = unusedPackages(foreign, kept);

  const edits = [...kept].flatMap(([path, text]) => {
    const next = isLicense(path)
      ? text
      : renamed(edited(path, text, answers, packages), answers.name);

    return next === files.get(path) ? [] : [[path, next] as const];
  });

  return { edits: new Map(edits), deletions };
};

// One line for each change. A folder that goes as a whole is one line.
export const describePlan = (files: Files, { edits, deletions }: Plan): ReadonlyArray<string> => {
  const kept = [...files.keys()].filter((path) => !deletions.includes(path));

  const highestGone = (path: string): string => {
    const folders = path.split("/").slice(0, -1);

    const gone = folders
      .map((_folder, index) => `${folders.slice(0, index + 1).join("/")}/`)
      .find((folder) => !kept.some((other) => other.startsWith(folder)));

    return gone ?? path;
  };

  return [
    ...[...edits.keys()].map((path) => `  edit    ${path}`),
    ...[...new Set(deletions.map(highestGone))].map((path) => `  delete  ${path}`),
  ];
};
