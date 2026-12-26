import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import { parseArgs } from "node:util";

import { Result, Schema } from "effect";

import { type MessageFile, messageProblems, type MessageTree } from "./message-rules.ts";

export const APP_DIR = join(import.meta.dirname, "..");
export const CATALOGS = "src/language/catalogs.gen.ts";

const Tree: Schema.Codec<MessageTree> = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.suspend(() => Tree)]),
);

const readMessages = (app: string, path: string): MessageTree => {
  const json = Result.try(() => JSON.parse(readFileSync(join(app, path), "utf8")));

  if (Result.isFailure(json)) {
    throw new Error(`${path} is not valid JSON. ${String(json.failure)}`);
  }

  return Result.getOrThrowWith(
    Schema.decodeUnknownResult(Tree)(json.success),
    (error) => new Error(`${path} may only have texts and groups of texts. ${String(error)}`),
  );
};

export const readFolder = (app: string, folder: string): ReadonlyArray<MessageFile> =>
  globSync(`${folder}/*.json`, { cwd: app })
    .toSorted()
    .map((path) => ({ language: parse(path).name, messages: readMessages(app, path) }));

const catalogEntry = (language: string, folder: string): string => {
  const { direction } = new Intl.Locale(language).getTextInfo();

  return `  ${JSON.stringify(language)}: { direction: "${direction}" as const, load: () => import("../../${folder}/${language}.json") as Texts },`;
};

// The cast is safe, because the check gives every language the keys and placeholders of English.
export const catalogModule = (
  english: MessageTree,
  folders: ReadonlyMap<string, string>,
): string => `// Generated from messages/*.json. Do not edit.
export const languages = ${JSON.stringify([...folders.keys()])} as const;

type Texts = Promise<{ default: Messages }>;

export const catalogs = {
${[...folders].map(([language, folder]) => catalogEntry(language, folder)).join("\n")}
};

// The English text itself, so that a call knows the placeholders of its message.
export type Messages = ${JSON.stringify(english, null, 2)};
`;

// Checks the message files, and writes the list of languages and the types of the texts. With
// `write` off, it only says whether they were right.
export const updateCatalogs = (app: string = APP_DIR, write = true): "current" | "stale" => {
  const files = readFolder(app, "messages");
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
    new Map(files.map(({ language }) => [language, "messages"])),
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
      throw new Error(`${CATALOGS} is stale. Run: vp run @lugsail/app#messages`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
};

if (import.meta.main) {
  main();
}
