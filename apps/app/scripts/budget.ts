// Bundle budget logic. Pure: takes the Vite manifest and a size function, returns rows.
//
// Cold JS: the entry chunk plus everything it imports statically. That is what the first
// page view downloads before it can run. Route JS: one lazy route plus its static imports,
// minus what the cold load already has.
import { Schema } from "effect";

const Chunk = Schema.Struct({
  file: Schema.String,
  isEntry: Schema.optionalKey(Schema.Boolean),
  isDynamicEntry: Schema.optionalKey(Schema.Boolean),
  imports: Schema.optionalKey(Schema.Array(Schema.String)),
  css: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const Manifest = Schema.Record(Schema.String, Chunk);

export type Manifest = typeof Manifest.Type;

export const BUDGETS = {
  coldJs: 150 * 1024,
  routeJs: 50 * 1024,
  css: 20 * 1024,
  // As sent with no compression. A public page has nothing else to run.
  publicJs: 1_000,
} as const;

export interface BudgetRow {
  readonly name: string;
  readonly bytes: number;
  readonly limit: number;
}

// Every manifest key reachable through static imports, the start included.
const closureOf = (manifest: Manifest, start: string): ReadonlySet<string> => {
  const seen = new Set<string>();
  const queue = [start];

  for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
    if (!seen.has(key)) {
      seen.add(key);
      queue.push(...(manifest[key]?.imports ?? []));
    }
  }

  return seen;
};

const sum = (values: ReadonlyArray<number>): number =>
  values.reduce((total, value) => total + value, 0);

export const measure = (
  manifest: Manifest,
  sizeOf: (file: string) => number,
): ReadonlyArray<BudgetRow> => {
  const cold = new Set<string>();

  for (const key of Object.keys(manifest)) {
    if (manifest[key]?.isEntry === true) {
      for (const dep of closureOf(manifest, key)) {
        cold.add(dep);
      }
    }
  }

  const fileOf = (key: string): string => manifest[key]?.file ?? key;

  // Bytes a route adds on top of the cold load.
  const routeBytes = (key: string): number =>
    sum(
      [...closureOf(manifest, key)].flatMap((dep) => (cold.has(dep) ? [] : [sizeOf(fileOf(dep))])),
    );

  const routes = Object.keys(manifest).flatMap((key) =>
    manifest[key]?.isDynamicEntry === true
      ? [{ name: `route ${key}`, bytes: routeBytes(key), limit: BUDGETS.routeJs }]
      : [],
  );

  const cssFiles = new Set(Object.values(manifest).flatMap((chunk) => chunk.css ?? []));

  return [
    {
      name: "cold JS (entry + static imports)",
      bytes: sum([...cold].map((key) => sizeOf(fileOf(key)))),
      limit: BUDGETS.coldJs,
    },
    ...routes,
    { name: "CSS (all)", bytes: sum([...cssFiles].map(sizeOf)), limit: BUDGETS.css },
  ];
};
