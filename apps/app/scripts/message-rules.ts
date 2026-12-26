import { type MessageFormatElement, parse, TYPE } from "@formatjs/icu-messageformat-parser";
import { Predicate } from "effect";

export interface MessageTree {
  readonly [key: string]: string | MessageTree;
}

export interface MessageFile {
  readonly language: string;
  readonly messages: MessageTree;
}

type Kind = keyof typeof IN_WORDS;

// What the code must pass in for one message.
type Placeholders = ReadonlyMap<string, Kind>;

const IN_WORDS = {
  text: "text",
  cardinal: "a count",
  ordinal: "an order, such as 2nd",
} as const;

type Report = (problem: string) => void;

const KEY = /^[\w-]+$/u;

const EXACT_NUMBER = /^=\d+$/u;

// The shortest standard name of the same language: es for es-Latn, and pt for pt-BR.
const standardName = (language: string): string | undefined => {
  try {
    const { baseName } = new Intl.Locale(language);
    const name = new Intl.Locale(baseName).minimize().toString();

    return Intl.PluralRules.supportedLocalesOf(name)[0];
  } catch {
    return undefined;
  }
};

const languageProblem = (language: string): string | null => {
  const name = standardName(language);

  if (name === undefined) {
    return `this version of Node does not know the language "${language}". Name the file by a standard code, such as es or es-MX.`;
  }

  return name === language
    ? null
    : `rename this file to ${name}.json. Each language has one name, the shortest.`;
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
      } else if (Object.keys(value).length === 0) {
        report(`"${prefix}${key}" has no texts. Delete it.`);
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
      `uses "${name}" in a way that the check cannot compare yet. Use only {name} and plurals, and pass numbers and dates in already written.`,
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
        case TYPE.plural:
          if (element.offset !== 0) {
            reportFormat(element.value);
          }

          add(element.value, element.pluralType ?? "cardinal");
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

    report(`is not a valid message (${reason}). Close each {, and write '{' for a brace.`);

    return null;
  }
};

const compare = (english: Placeholders, translated: Placeholders, report: Report): void => {
  for (const [name, kind] of english) {
    const other = translated.get(name);

    if (other === undefined) {
      report(`must use {${name}}, as the English text does.`);
    } else if (other !== kind) {
      report(
        `uses {${name}} as ${IN_WORDS[other]}, and the English text uses it as ${IN_WORDS[kind]}. Use the same kind.`,
      );
    }
  }

  for (const name of translated.keys()) {
    if (!english.has(name)) {
      report(`uses {${name}}, and the English text does not. Fix the name.`);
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
