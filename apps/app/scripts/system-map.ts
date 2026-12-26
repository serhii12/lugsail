import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { Predicate, Schema } from "effect";

import { declaredActions } from "../src/server/business/action/action.ts";

const Listed = Schema.Struct({
  name: Schema.String,
  does: Schema.String,
  allowed: Schema.Array(Schema.String),
  confirm: Schema.optionalKey(Schema.Boolean),
  refuses: Schema.Array(Schema.String),
  records: Schema.optionalKey(Schema.String),
});

type Listed = typeof Listed.Type;

const Interface = Schema.Struct({
  actions: Schema.optionalKey(Schema.Record(Schema.String, Listed)),
});

interface Feature {
  readonly title: string;
  readonly actions: ReadonlyArray<Listed>;
}

const INTRO = `# What the system can do

This page is generated from the actions in the code. Do not edit it. Change the action, then run \`node apps/app/scripts/system-map.ts\`.

- **Needs a person**: only a signed-in person in a browser can do it. An agent, a script or any other software is refused with \`needs-confirmation\`.
- **Can refuse with**: the reasons this action can say no. Every action also refuses a wrong input with \`invalid-input\` and a role that is not on its list with \`forbidden\`.
- **Records**: the event that the change leaves in the audit log.
`;

const code = (value: string): string => `\`${value}\``;

const COLUMNS: ReadonlyArray<readonly [title: string, cell: (action: Listed) => string]> = [
  ["Action", ({ name }) => code(name)],
  ["What it does", ({ does }) => does.replaceAll("|", String.raw`\|`)],
  ["Who may", ({ allowed }) => allowed.join(", ")],
  ["Needs a person", ({ confirm }) => (confirm === true ? "yes" : "no")],
  ["Can refuse with", ({ refuses }) => refuses.map(code).join(", ") || "nothing more"],
  ["Records", ({ records }) => (records === undefined ? "nothing" : code(records))],
];

// Pads like the formatter, so `vp check --fix` never changes the page and makes it stale.
const table = (actions: ReadonlyArray<Listed>): string => {
  const columns = COLUMNS.map(([title, cell]) => {
    const cells = [title, ...actions.map(cell)];
    const width = Math.max(...cells.map(({ length }) => length));

    return [title, "-".repeat(width), ...cells.slice(1)].map((text) => text.padEnd(width));
  });

  const line = (row: number): string => `| ${columns.map((column) => column[row]).join(" | ")} |`;

  return [line(0), line(1), ...actions.map((_action, index) => line(index + 2))].join("\n");
};

export const systemMap = (features: ReadonlyArray<Feature>): string => {
  const sections = features.map(({ title, actions }) => `## ${title}\n\n${table(actions)}\n`);

  return [INTRO, ...(sections.length === 0 ? ["There are no features yet.\n"] : sections)].join(
    "\n",
  );
};

const titleOf = (folder: string): string =>
  `${folder.charAt(0).toUpperCase()}${folder.slice(1).replaceAll("-", " ")}`;

const readFile = async (business: string, path: string) => {
  const module = Object.entries<unknown>(await import(pathToFileURL(join(business, path)).href));
  const exported = Object.fromEntries(module);
  const { dir, name } = parse(path);

  if (!Schema.is(Interface)(exported)) {
    throw new Error(`Only complete actions belong in \`actions\` of business/${path}.`);
  }

  return {
    title: titleOf(name),
    actions: dir === name ? Object.values(exported.actions ?? {}) : [],
    values: Object.values<unknown>(exported),
  };
};

const readFeatures = async (business: string): Promise<ReadonlyArray<Feature>> => {
  const paths = globSync("**/*.ts", { cwd: business }).toSorted();
  const files = await Promise.all(paths.map(async (path) => readFile(business, path)));

  const declared: ReadonlySet<Listed> = declaredActions();
  const listed = new Set(files.flatMap(({ actions }) => actions));
  const values = files.flatMap((file) => file.values);
  const held = values.filter(Predicate.isObject).flatMap((value) => Object.values<unknown>(value));

  const isPlaced = (action: Listed): boolean =>
    declared.has(action) &&
    listed.has(action) &&
    [...values, ...held].filter((value) => value === action).length === 1;

  const misplaced = [...declared.union(listed)].filter((action) => !isPlaced(action));

  if (misplaced.length > 0) {
    throw new Error(
      `${misplaced.map(({ name }) => name).join(", ")}: list it once, in \`actions\` of business/<feature>/<feature>.ts, made with action().`,
    );
  }

  return files.filter(({ actions }) => actions.length > 0);
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      check: { type: "boolean", default: false },
      business: {
        type: "string",
        default: join(import.meta.dirname, "../src/server/business"),
      },
      page: { type: "string", default: join(import.meta.dirname, "../../../docs/system.md") },
    },
  });

  const map = systemMap(await readFeatures(values.business));

  if (!values.check) {
    writeFileSync(values.page, map);
    console.log(`Wrote ${values.page}`);

    return;
  }

  if (!existsSync(values.page) || readFileSync(values.page, "utf8") !== map) {
    console.error(`${values.page} is stale. Run: node apps/app/scripts/system-map.ts`);
    process.exitCode = 1;
  }
};

if (import.meta.main) {
  await main();
}
