import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { Predicate, Schema } from "effect";

import { type Action, declaredActions, gateCodesOf } from "../src/server/business/action/action.ts";
import { loadServed } from "./served-actions.ts";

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
  price: Schema.optionalKey(
    Schema.Struct({
      amount: Schema.Int,
      currency: Schema.String,
      title: Schema.String,
      makes: Schema.Struct({ name: Schema.String }),
    }),
  ),
  refuses: Schema.Array(Schema.String),
  records: Schema.optionalKey(Schema.String),
});

type Listed = typeof Listed.Type;

const ListedJob = Schema.Struct({
  name: Schema.String,
  does: Schema.String,
  steps: Schema.Record(Schema.String, Schema.Struct({ timeoutMs: Schema.Int })),
  everyMinutes: Schema.optionalKey(Schema.Int),
});

type ListedJob = typeof ListedJob.Type;

const ListedEmail = Schema.Struct({ name: Schema.String, does: Schema.String });

type ListedEmail = typeof ListedEmail.Type;

const Interface = Schema.Struct({
  jobs: Schema.optionalKey(Schema.Record(Schema.String, ListedJob)),
  emails: Schema.optionalKey(Schema.Record(Schema.String, ListedEmail)),
  actions: Schema.optionalKey(Schema.Record(Schema.String, Listed)),
});

interface Feature {
  readonly title: string;
  readonly actions: ReadonlyArray<Action>;
  readonly jobs?: ReadonlyArray<ListedJob>;
  readonly emails?: ReadonlyArray<ListedEmail>;
}

export const BUSINESS = join(import.meta.dirname, "../src/server/business");

const code = (value: string): string => `\`${value}\``;

const KEY_REFUSALS: ReadonlyArray<string> = [
  "idempotency-key-required",
  "idempotency-key-in-use",
  "idempotency-key-reused",
];

const INTRO = `# What the system can do

This page is generated from the actions in the code. Do not edit it. Change the action, then run \`node apps/app/scripts/system-map.ts\`.

- **Who may**: roles are roles in one tenant. **anyone** needs no account, so read those rows twice in a review.
- **Needs a person**: only a signed-in person in a browser can do it. An agent, a script or any other software is refused with \`needs-confirmation\`.
- **Can refuse with**: the reasons this action can say no. Every action also refuses a wrong input with \`invalid-input\`. One that is not for anyone refuses a caller who is not signed in with \`unauthenticated\`, software whose token names no client with \`client-required\`, and software whose token lacks the scope with \`insufficient-scope\`. One with roles refuses someone outside the tenant with \`not-found\`, and another role with \`forbidden\`. A call that brings an idempotency key can also get one of ${KEY_REFUSALS.map(code).join(", ")}, the first when the key is malformed.
- **Records**: the event that the change leaves in the audit log.

## The idempotency key

Send it in the \`idempotency-key\` header of a write. A retry with the same key then does not do the work twice.

- A key belongs to one call. Make a new one for each new call, and use it again only to retry that call.
- For an action that **anyone** may run, the key must be a random UUID that the caller makes, such as from \`crypto.randomUUID()\`. Whoever has the key gets the answer, so keep it secret.
- After a 409 with \`idempotency-key-in-use\`, send the same call with the same key again after the number of seconds in \`Retry-After\`. The client in \`src/client/api.ts\` gives that number as \`retryAfterSeconds\`, and never retries a write on its own.
- For 24 hours, a retry gets the first answer. After that, an action that needs a key still does not run twice, but the answer shows the thing as it is by then.
`;

const whoMay = ({ allowed }: Action): string => {
  if (allowed === "anyone") {
    return "**anyone**";
  }

  return allowed === "signed-in" ? "anyone signed in" : allowed.join(", ");
};

// What the page says once for all actions, so that a row shows only what is special about it.
const isSaidAbove = ({ allowed, once }: Action, refusal: string): boolean =>
  refusal === "invalid-input" ||
  ["unauthenticated", "client-required", "insufficient-scope"].includes(refusal) ||
  (allowed !== "anyone" && ["not-found", "forbidden"].includes(refusal)) ||
  (once !== true && KEY_REFUSALS.includes(refusal));

const refusalsOf = (action: Action): ReadonlyArray<string> =>
  [...new Set([...action.refuses, ...gateCodesOf(action)])].filter(
    (refusal) => !isSaidAbove(action, refusal),
  );

type Columns<T> = ReadonlyArray<readonly [title: string, cell: (row: T) => string]>;

const sentence = ({ does }: { readonly does: string }): string =>
  does.replaceAll("|", String.raw`\|`);

// The route of each action comes from the manifest of the app. A folder with no route says so.
const actionColumns = (routes: ReadonlyMap<string, string>): Columns<Action> => [
  ["Action", ({ name }) => code(name)],
  ["Route", ({ name }) => code(routes.get(name) ?? "not served")],
  ["What it does", sentence],
  ["Who may", whoMay],
  ["Needs a person", ({ confirm }) => (confirm === true ? "yes" : "no")],
  ["Can refuse with", (action) => refusalsOf(action).map(code).join(", ") || "nothing more"],
  ["Records", ({ records }) => (records === undefined ? "nothing" : code(records))],
];

interface Sale {
  readonly name: string;
  readonly price: NonNullable<Listed["price"]>;
}

// The smallest unit is not always a hundredth: 1200 JPY is 1,200 yen.
const money = ({ amount, currency }: Sale["price"]): string => {
  const format = new Intl.NumberFormat("en", {
    style: "currency",
    currency,
    currencyDisplay: "code",
  });

  const { maximumFractionDigits: digits = 2 } = format.resolvedOptions();

  return format.format(amount / 10 ** digits).replaceAll("\u{A0}", " ");
};

const SALE_COLUMNS: Columns<Sale> = [
  ["Action", ({ name }) => code(name)],
  ["What the buyer pays for", ({ price }) => price.title.replaceAll("|", String.raw`\|`)],
  ["Price", ({ price }) => money(price)],
  ["Job that makes it", ({ price }) => code(price.makes.name)],
];

const SALES_INTRO =
  "One-time payments through Stripe Checkout. The price is in the code. The job starts once, when Stripe says that the order is paid.";

const startOf = ({ everyMinutes }: ListedJob): string =>
  everyMinutes === undefined ? "with a change" : `by itself, every ${everyMinutes} minutes`;

const JOB_COLUMNS: Columns<ListedJob> = [
  ["Job", ({ name }) => code(name)],
  ["What it does", sentence],
  [
    "Steps, and the limit of each try",
    ({ steps }) =>
      Object.entries(steps)
        .map(([step, { timeoutMs }]) => `${code(step)} ${timeoutMs / 1_000} s`)
        .join(", "),
  ],
  ["Starts", startOf],
];

const EMAIL_COLUMNS: Columns<ListedEmail> = [
  ["Mail", ({ name }) => code(name)],
  ["What it is for", sentence],
];

const JOBS_INTRO =
  "Work that runs after the answer, one step at a time. A step that fails runs again alone, at most 8 times in a day.";

// Pads like the formatter, so `vp check --fix` never changes the page and makes it stale.
const table = <T>(shown: Columns<T>, rows: ReadonlyArray<T>): string => {
  const columns = shown.map(([title, cell]) => {
    const cells = [title, ...rows.map(cell)];
    const width = Math.max(...cells.map(({ length }) => length));

    return [title, "-".repeat(width), ...cells.slice(1)].map((text) => text.padEnd(width));
  });

  const line = (row: number): string => `| ${columns.map((column) => column[row]).join(" | ")} |`;

  return [line(0), line(1), ...rows.map((_row, index) => line(index + 2))].join("\n");
};

export const systemMap = (
  features: ReadonlyArray<Feature>,
  routes: ReadonlyMap<string, string> = new Map(),
  onlyForSales: ReadonlyArray<string> = [],
): string => {
  const jobs = features.flatMap((feature) => feature.jobs ?? []);
  const emails = features.flatMap((feature) => feature.emails ?? []);

  const sales = features.flatMap(({ actions }) =>
    actions.flatMap(({ name, price }) => (price === undefined ? [] : [{ name, price }])),
  );

  const sections = features.flatMap(({ title, actions }) =>
    actions.length === 0 ? [] : [`## ${title}\n\n${table(actionColumns(routes), actions)}\n`],
  );

  return [
    INTRO,
    ...(sections.length === 0 ? ["There are no features yet.\n"] : sections),
    `# What it sells\n\n${sales.length === 0 ? "Nothing. No action has a price." : `${SALES_INTRO}\n\n${table(SALE_COLUMNS, sales)}`}\n`,
    ...(onlyForSales.length === 0
      ? []
      : [
          `With \`PAYMENTS\` set to null in \`settings.ts\`, the app does not have these: ${onlyForSales.map(code).join(", ")}.\n`,
        ]),
    ...(jobs.length === 0
      ? []
      : [`# What runs in the background\n\n${JOBS_INTRO}\n\n${table(JOB_COLUMNS, jobs)}\n`]),
    ...(emails.length === 0
      ? []
      : [`# The mails that it sends\n\n${table(EMAIL_COLUMNS, emails)}\n`]),
  ].join("\n");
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
    jobs: Object.values(exported.jobs ?? {}),
    emails: Object.values(exported.emails ?? {}),
    values: Object.values<unknown>(exported),
  };
};

export const readFeatures = async (business: string): Promise<ReadonlyArray<Feature>> => {
  const paths = globSync("**/*.ts", { cwd: business }).toSorted();
  const files = await Promise.all(paths.map(async (path) => readFile(business, path)));

  const listed = new Set(files.flatMap(({ actions }) => actions));
  const known = declaredActions();
  const declared: ReadonlySet<Listed> = known;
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

  return files.map(({ title, jobs, emails, actions }) => ({
    title,
    jobs,
    emails,
    actions: actions.flatMap((listing) => [...known].filter((action) => action === listing)),
  }));
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      check: { type: "boolean", default: false },
      business: { type: "string", default: BUSINESS },
      page: { type: "string", default: join(import.meta.dirname, "../../../docs/system.md") },
      actions: {
        type: "string",
        default: join(import.meta.dirname, "../../../docs/actions.json"),
      },
    },
  });

  const [features, served] = await Promise.all([
    readFeatures(values.business),
    values.business === BUSINESS ? loadServed() : null,
  ]);

  const outputs = new Map([
    [values.page, systemMap(features, served?.routes, served?.onlyForSales)],
  ]);

  if (served !== null) {
    outputs.set(values.actions, served.json);
  }

  if (!values.check) {
    for (const [path, text] of outputs) {
      writeFileSync(path, text);
      console.log(`Wrote ${path}`);
    }

    return;
  }

  for (const [path, text] of outputs) {
    if (!existsSync(path) || readFileSync(path, "utf8") !== text) {
      console.error(`${path} is stale. Run: node apps/app/scripts/system-map.ts`);
      process.exitCode = 1;
    }
  }
};

if (import.meta.main) {
  await main();
}
