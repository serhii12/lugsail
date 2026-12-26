import type { SourceCode } from "vite-plus/lint/plugins";

import { type CommentUnit, isPlainSeparator, ownLines } from "./comments.ts";

export interface TextFix {
  readonly range: [number, number];
  readonly text: string;
}

// Places with one statement or member per line. A comment there is in no expression.
const PLAIN_PARENTS = new Set([
  "Program",
  "BlockStatement",
  "StaticBlock",
  "ClassBody",
  "SwitchStatement",
  "SwitchCase",
  "TSEnumBody",
  "TSInterfaceBody",
  "TSModuleBlock",
]);

const DECLARED_NAME =
  /^\s*(?:(?:export|default|declare|abstract|async)\s+)*(?:const|let|var|function\*?|class|interface|type|enum)\s+([\p{L}\d_$]+)/u;

const wordsOf = (name: string): string =>
  name
    .replaceAll(/(\p{Ll}|\d)(\p{Lu})/gu, "$1 $2")
    .replaceAll(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replaceAll(/[\s_$]+/gu, " ")
    .trim()
    .toLowerCase();

// True when the comment is one line, with the name that the next line declares.
export function repeatsName({ lines }: SourceCode, unit: CommentUnit): boolean {
  const [text, ...rest] = unit.lines.filter((line) => !isPlainSeparator(line));
  const name = DECLARED_NAME.exec(lines[unit.loc.end.line] ?? "")?.[1];

  if (text === undefined || rest.length > 0 || name === undefined || !unit.alone) return false;

  return /^[\p{L} ]+$/u.test(text) && wordsOf(text) === wordsOf(name);
}

// U+2028, U+2029 and a lone carriage return end a `//` comment, so text after one becomes code.
export const isFixable = (sourceCode: SourceCode, unit: CommentUnit): boolean =>
  ownLines(sourceCode.text, unit) &&
  !/[\u2028\u2029]|\r(?!\n)/u.test(sourceCode.text.slice(unit.start, unit.end)) &&
  PLAIN_PARENTS.has(sourceCode.getNodeByRangeIndex(unit.start)?.type ?? "");

const isBlank = (line: string | undefined): boolean => (line ?? "").trim() === "";

// True when the lines are the first in a block, a case or the file.
const isAtStart = (sourceCode: SourceCode, { comments: [comment] }: CommentUnit, first: number) => {
  const token = comment && sourceCode.getTokenBefore(comment);

  return token
    ? token.loc.end.line === first - 1 && /^[{:]$/u.test(token.value)
    : sourceCode.lines.slice(0, first - 1).every(isBlank);
};

const isAtEnd = ({ lines }: SourceCode, last: number): boolean =>
  /^\s*\}/u.test(lines[last] ?? "") || lines.slice(last).every(isBlank);

const offsetOf = (sourceCode: SourceCode, line: number): number =>
  line > sourceCode.lines.length
    ? sourceCode.text.length
    : sourceCode.getIndexFromLoc({ line, column: 0 });

// Deletes whole lines, counted from 1, and one blank line where two would meet. Null when the
// code that is left would need the formatter, because that runs before the fix.
export function deleteLines(
  sourceCode: SourceCode,
  unit: CommentUnit,
  [first, last]: readonly [number, number],
): TextFix | null {
  const { lines } = sourceCode;
  const below = lines[last];
  const opens = isAtStart(sourceCode, unit, first);
  const followsBlank = first > 1 && isBlank(lines[first - 2]);

  if (isAtEnd(sourceCode, last) && (opens || followsBlank)) return null;

  const from = followsBlank && isBlank(below) ? first - 1 : first;
  const to = opens && isBlank(below) ? last + 1 : last;

  return { range: [offsetOf(sourceCode, from), offsetOf(sourceCode, to + 1)], text: "" };
}
