import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { Predicate, Schema } from "effect";

const Listed = Schema.Struct({
  name: Schema.String,
  does: Schema.String,
  allowed: Schema.Array(Schema.String),
  confirm: Schema.optionalKey(Schema.Boolean),
  refuses: Schema.Array(Schema.String),
  records: Schema.optionalKey(Schema.String),
});

type Listed = typeof Listed.Type;

interface Feature {
  readonly title: string;
  readonly actions: ReadonlyArray<Listed>;
}

const HEADER = [
  "Action",
  "What it does",
  "Who may",
  "Needs a person",
  "Can refuse with",
  "Records",
] as const;

const INTRO = `# What the system can do

This page is generated from the actions in the code. Do not edit it. Change the action, then run \`node apps/app/scripts/system-map.ts\`.

- **Needs a person**: only a signed-in person in a browser can do it. An agent, a script or any other software is refused with \`needs-confirmation\`.
- **Can refuse with**: the reasons this action can say no. Every action also refuses a wrong input with \`invalid-input\` and a role that is not on its list with \`forbidden\`.
- **Records**: the event that the change leaves in the audit log.
`;

const code = (value: string): string => `\`${value}\``;

const cellsOf = (action: Listed): ReadonlyArray<string> => [
  code(action.name),
  action.does.replaceAll("|", String.raw`\|`),
  action.allowed.join(", "),
  action.confirm === true ? "yes" : "no",
  action.refuses.length === 0 ? "nothing more" : action.refuses.map(code).join(", "),
  action.records === undefined ? "nothing" : code(action.records),
];

// Pads like the formatter, so `vp check --fix` never changes the page and makes it stale.
const table = (rows: ReadonlyArray<ReadonlyArray<string>>): string => {
  const widths = HEADER.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0)),
  );

  const line = (cells: ReadonlyArray<string>): string =>
    `| ${widths.map((width, column) => (cells[column] ?? "").padEnd(width)).join(" | ")} |`;

  return [line(HEADER), line(widths.map((width) => "-".repeat(width))), ...rows.map(line)].join(
    "\n",
  );
};

export const systemMap = (features: ReadonlyArray<Feature>): string => {
  const sections = features.map(
    ({ title, actions }) => `## ${title}\n\n${table(actions.map(cellsOf))}\n`,
  );

  return [INTRO, ...(sections.length === 0 ? ["There are no features yet.\n"] : sections)].join(
    "\n",
  );
};

const titleOf = (folder: string): string =>
  `${folder.charAt(0).toUpperCase()}${folder.slice(1).replaceAll("-", " ")}`;

const isAction = Schema.is(Listed);

const actionsIn = async (file: string): Promise<ReadonlyArray<Listed>> => {
  const exported = Object.values<unknown>(await import(pathToFileURL(file).href));

  return exported.flatMap((value) =>
    Predicate.isObject(value) ? Object.values(value).filter(isAction) : [],
  );
};

const readFeatures = async (business: string): Promise<ReadonlyArray<Feature>> => {
  const features = await Promise.all(
    readdirSync(business)
      .toSorted()
      .map((folder) => ({ folder, file: join(business, folder, `${folder}.ts`) }))
      .filter(({ file }) => existsSync(file))
      .map(async ({ folder, file }) => ({
        title: titleOf(folder),
        actions: await actionsIn(file),
      })),
  );

  return features.filter(({ actions }) => actions.length > 0);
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
