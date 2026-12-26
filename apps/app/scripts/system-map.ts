import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { Predicate, Schema } from "effect";

import { declaredActions } from "../src/server/business/action/action.ts";

const Listed = Schema.Struct({
  name: Schema.String,
  does: Schema.String,
  allowed: Schema.Union([
    Schema.Literals(["anyone", "signed-in"]),
    Schema.Array(Schema.Literals(["owner", "admin", "member"])),
  ]),
  confirm: Schema.optionalKey(Schema.Boolean),
  once: Schema.optionalKey(Schema.Boolean),
  costs: Schema.optionalKey(Schema.Boolean),
  price: Schema.optionalKey(Schema.Struct({ amount: Schema.Int, currency: Schema.String })),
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

export const BUSINESS = join(import.meta.dirname, "../src/server/business");

const code = (value: string): string => `\`${value}\``;

const KEY_REFUSALS = [
  "idempotency-key-required",
  "idempotency-key-in-use",
  "idempotency-key-reused",
];

const INTRO = `# What the system can do

This page is generated from the actions in the code. Do not edit it. Change the action, then run \`node apps/app/scripts/system-map.ts\`.

- **Who may**: roles are roles in one tenant. **anyone** needs no account, so read those rows twice in a review.
- **Needs a person**: only a signed-in person in a browser can do it. An agent, a script or any other software is refused with \`needs-confirmation\`.
- **Can refuse with**: the reasons this action can say no. Every action also refuses a wrong input with \`invalid-input\`. One that is not for anyone refuses a caller who is not signed in with \`unauthenticated\`. One with roles refuses someone outside the tenant with \`not-found\`, and another role with \`forbidden\`. A call that brings an idempotency key can also get one of ${KEY_REFUSALS.map(code).join(", ")}, the first when the key is malformed.
- **Records**: the event that the change leaves in the audit log.

## The idempotency key

Send it in the \`idempotency-key\` header of a write. A retry with the same key then does not do the work twice.

- A key belongs to one call. Make a new one for each new call, and use it again only to retry that call.
- For an action that **anyone** may run, the key must be a random UUID that the caller makes, such as from \`crypto.randomUUID()\`. Whoever has the key gets the answer, so keep it secret.
- After a 409 with \`idempotency-key-in-use\`, send the same call with the same key again after the number of seconds in \`Retry-After\`. The client in \`src/client/api.ts\` gives that number as \`retryAfterSeconds\`, and never retries a write on its own.
- For 24 hours, a retry gets the first answer. After that, an action that needs a key still does not run twice, but the answer shows the thing as it is by then.
`;

const whoMay = ({ allowed }: Listed): string => {
  if (allowed === "anyone") {
    return "**anyone**";
  }

  return allowed === "signed-in" ? "anyone signed in" : allowed.join(", ");
};

const refusalsOf = ({ allowed, refuses, once, costs, price }: Listed): ReadonlyArray<string> => [
  ...new Set([
    ...refuses,
    ...(allowed === "anyone" && costs === true ? ["bot-check-failed"] : []),
    ...(price === undefined ? [] : ["payment-required"]),
    ...(once === true ? KEY_REFUSALS : []),
  ]),
];

const COLUMNS: ReadonlyArray<readonly [title: string, cell: (action: Listed) => string]> = [
  ["Action", ({ name }) => code(name)],
  ["What it does", ({ does }) => does.replaceAll("|", String.raw`\|`)],
  ["Who may", whoMay],
  ["Needs a person", ({ confirm }) => (confirm === true ? "yes" : "no")],
  ["Can refuse with", (action) => refusalsOf(action).map(code).join(", ") || "nothing more"],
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

export const readFeatures = async (business: string): Promise<ReadonlyArray<Feature>> => {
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
      business: { type: "string", default: BUSINESS },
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
