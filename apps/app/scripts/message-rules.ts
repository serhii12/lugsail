import { type MessageFormatElement, parse, TYPE } from "@formatjs/icu-messageformat-parser";
import { Predicate } from "effect";

export interface MessageTree {
  readonly [key: string]: string | MessageTree;
}

export interface MessageFile {
  readonly language: string;
  readonly messages: MessageTree;
}

type Kind = "text" | "number" | "tag";

// What the code must pass in for one message.
type Placeholders = ReadonlyMap<string, Kind>;

const IN_WORDS = { text: "text", number: "a number", tag: "a tag" } as const;

type Report = (problem: string) => void;

const KEY = /^[\w-]+$/u;

const EXACT_NUMBER = /^=\d+$/u;

const write = (name: string, kind: Kind | undefined): string =>
  kind === "tag" ? `<${name}>` : `{${name}}`;

const canonicalOf = (language: string): string | undefined => {
  try {
    return Intl.getCanonicalLocales(language)[0];
  } catch {
    return undefined;
  }
};

const languageProblem = (language: string): string | null => {
  const canonical = canonicalOf(language);

  if (canonical === undefined || Intl.PluralRules.supportedLocalesOf(canonical).length === 0) {
    return `this version of Node does not know the language "${language}". Name the file by a standard code, such as es or pt-BR.`;
  }

  return canonical === language ? null : `rename this file to ${canonical}.json.`;
};

const flatten = (tree: MessageTree, report: Report): ReadonlyMap<string, string> => {
  const texts = new Map<string, string>();

  const walk = (group: MessageTree, prefix: string): void => {
    for (const [key, value] of Object.entries(group)) {
      if (!KEY.test(key)) {
        report(`the key "${key}" may only have letters, digits, - and _.`);
      }

      if (Predicate.isString(value)) {
        texts.set(`${prefix}${key}`, value);
      } else {
        walk(value, `${prefix}${key}.`);
      }
    }
  };

  walk(tree, "");

  return texts;
};

const pluralProblems = (
  language: string,
  { value: name, options, pluralType }: Extract<MessageFormatElement, { type: TYPE.plural }>,
): ReadonlyArray<string> => {
  const rules = new Intl.PluralRules(language, { type: pluralType ?? "cardinal" });
  const forms: ReadonlyArray<string> = rules.resolvedOptions().pluralCategories.toSorted();
  const needs = `This language needs: ${forms.join(", ")}.`;

  const missing = forms.flatMap((form) =>
    Object.hasOwn(options, form) ? [] : [`has no "${form}" form for {${name}}. ${needs}`],
  );

  const unknown = Object.keys(options).flatMap((form) =>
    forms.includes(form) || EXACT_NUMBER.test(form)
      ? []
      : [`has a form "${form}" for {${name}}. ${needs} An exact number is written =0.`],
  );

  return [...missing, ...unknown];
};

const readPlaceholders = (language: string, text: string, report: Report): Placeholders => {
  const found = new Map<string, Kind>();

  const add = (name: string, kind: Kind) => {
    const earlier = found.get(name) ?? kind;

    if (earlier !== kind) {
      report(
        `uses {${name}} as ${IN_WORDS[earlier]} and as ${IN_WORDS[kind]}. Give each its own name.`,
      );
    }

    found.set(name, kind);
  };

  const reportFormat = (name: string) =>
    report(
      `formats {${name}} in the message, and the check cannot compare that yet. Use {${name}} and pass it in formatted, or use plural.`,
    );

  const walk = (elements: ReadonlyArray<MessageFormatElement>): void => {
    for (const element of elements) {
      switch (element.type) {
        case TYPE.literal:
        case TYPE.pound:
          break;
        case TYPE.argument:
          add(element.value, "text");
          break;
        case TYPE.tag:
          add(element.value, "tag");
          walk(element.children);
          break;
        case TYPE.plural:
          if (element.offset !== 0) {
            reportFormat(element.value);
          }

          add(element.value, "number");
          pluralProblems(language, element).forEach(report);
          Object.values(element.options).forEach(({ value }) => walk(value));
          break;
        default:
          reportFormat(element.value);
      }
    }
  };

  walk(parse(text, { requiresOtherClause: false }));

  return found;
};

const placeholdersOf = (language: string, text: string, report: Report): Placeholders | null => {
  if (text.trim() === "") {
    report("is empty. Write the text.");

    return null;
  }

  try {
    return readPlaceholders(language, text, report);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown";

    report(
      `is not a valid message (${reason}). Close each { and <tag>, and write '{' for a brace.`,
    );

    return null;
  }
};

const compare = (english: Placeholders, translated: Placeholders, report: Report): void => {
  for (const [name, kind] of english) {
    const other = translated.get(name);

    if (other === undefined) {
      report(`must use ${write(name, kind)}, as the English text does.`);
    } else if (other !== kind) {
      report(
        `uses {${name}} as ${IN_WORDS[other]}, and the English text uses it as ${IN_WORDS[kind]}. Use the same kind.`,
      );
    }
  }

  for (const [name, kind] of translated) {
    if (!english.has(name)) {
      report(`uses ${write(name, kind)}, and the English text does not. Fix the name.`);
    }
  }
};

const fileProblems = (english: MessageFile, { language, messages }: MessageFile) => {
  const problems: string[] = [];
  const report: Report = (problem) => problems.push(`messages/${language}.json: ${problem}`);
  const unknownLanguage = languageProblem(language);

  if (unknownLanguage !== null) {
    report(unknownLanguage);

    return problems;
  }

  const wanted = flatten(english.messages, () => {});
  const translated = flatten(messages, report);

  for (const [key, text] of wanted) {
    if (!translated.has(key)) {
      report(`"${key}" is missing. Translate this and add it: "${text}"`);
    }
  }

  for (const [key, text] of translated) {
    const source = wanted.get(key);
    const reportKey: Report = (problem) => report(`"${key}" ${problem}`);

    if (source === undefined) {
      reportKey("is not in messages/en.json. Fix the name or delete it.");
      continue;
    }

    const placeholders = placeholdersOf(language, text, reportKey);
    const expected = placeholdersOf(english.language, source, () => {});

    if (placeholders !== null && expected !== null) {
      compare(expected, placeholders, reportKey);
    }
  }

  return problems;
};

// English is the source: every other file must have its keys and its placeholders.
export const messageProblems = (
  english: MessageFile,
  files: ReadonlyArray<MessageFile>,
): ReadonlyArray<string> => files.flatMap((file) => fileProblems(english, file));
