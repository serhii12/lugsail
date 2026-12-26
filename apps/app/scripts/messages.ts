import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import { parseArgs } from "node:util";

import { Result, Schema } from "effect";

import { type MessageFile, messageProblems, type MessageTree } from "./message-rules.ts";

export const APP_DIR = join(import.meta.dirname, "..");
const CATALOGS = "src/language/catalogs.gen.ts";

const Tree: Schema.Codec<MessageTree> = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.suspend(() => Tree)]),
);

// JSON.parse keeps the last of two equal keys and says nothing.
const repeatedKey = (json: string): string | undefined => {
  const groups: Set<string>[] = [];

  for (const [token, written] of json.matchAll(
    /("(?:[^"\\]|\\.)*")\s*:|"(?:[^"\\]|\\.)*"|[{}]/gu,
  )) {
    // The same key can be written in two ways: "a" and "\\u0061".
    const key: string | undefined = written === undefined ? undefined : JSON.parse(written);

    if (token === "{") {
      groups.push(new Set());
    } else if (token === "}") {
      groups.pop();
    } else if (key !== undefined && groups.at(-1)?.has(key) === true) {
      return key;
    } else if (key !== undefined) {
      groups.at(-1)?.add(key);
    }
  }

  return undefined;
};

const readMessages = (app: string, path: string): MessageTree => {
  const text = readFileSync(join(app, path), "utf8");
  const json = Result.try(() => JSON.parse(text));

  if (Result.isFailure(json)) {
    throw new Error(`${path} is not valid JSON. ${String(json.failure)}`);
  }

  const repeated = repeatedKey(text);

  if (repeated !== undefined) {
    throw new Error(`${path} has "${repeated}" twice in one group. Delete one.`);
  }

  return Result.getOrThrowWith(
    Schema.decodeUnknownResult(Tree)(json.success),
    (error) => new Error(`${path} may only have texts and groups of texts. ${String(error)}`),
  );
};

const readFolder = (app: string): ReadonlyArray<MessageFile> =>
  globSync("messages/*.json", { cwd: app })
    .toSorted()
    .map((path) => ({ language: parse(path).name, messages: readMessages(app, path) }));

const catalogEntry = (language: string): string =>
  `  "${language}": () => import("../../messages/${language}.json", { with: { type: "json" } }),`;

const catalogModule = (
  english: MessageTree,
  languages: ReadonlyArray<string>,
): string => `// Generated from messages/*.json. Do not edit.
export const languages = ${JSON.stringify(languages)} as const;

export const catalogs = {
${languages.map(catalogEntry).join("\n")}
} as const;

// The English text itself, so that a call knows the placeholders of its message.
export type Messages = ${JSON.stringify(english, null, 2)};
`;

// Checks the message files, and writes the list of languages and the types of the texts. With
// `write` off, it only says whether they were right.
export const updateCatalogs = (app: string = APP_DIR, write = true): "current" | "stale" => {
  const files = readFolder(app);
  const english = files.find(({ language }) => language === "en");

  if (english === undefined) {
    throw new Error("messages/en.json is missing. Every other language is compared with it.");
  }

  const problems = messageProblems(english, files);

  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }

  const target = join(app, CATALOGS);

  const source = catalogModule(
    english.messages,
    files.map(({ language }) => language),
  );

  if (existsSync(target) && readFileSync(target, "utf8") === source) {
    return "current";
  }

  if (write) {
    writeFileSync(target, source);
  }

  return "stale";
};

const main = (): void => {
  const { values } = parseArgs({ options: { check: { type: "boolean", default: false } } });

  try {
    const state = updateCatalogs(APP_DIR, !values.check);

    if (values.check && state === "stale") {
      throw new Error(`${CATALOGS} is stale. Run: node apps/app/scripts/messages.ts`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
};

if (import.meta.main) {
  main();
}
