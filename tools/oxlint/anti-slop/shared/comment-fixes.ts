import type { SourceCode } from "vite-plus/lint/plugins";

import { type CommentUnit, ownLines } from "./comments.ts";

export interface TextFix {
  readonly range: [number, number];
  readonly text: string;
}

// Where a comment stands between statements or members, and the tokens that can come before it.
// The parser puts a decorator's arguments and the head of a switch in some of these too.
const PLACES = new Map([
  ["Program", ";}"],
  ["BlockStatement", ";}{"],
  ["StaticBlock", ";}{"],
  ["ClassBody", ";}{"],
  ["SwitchStatement", ";}{:"],
  ["SwitchCase", ";}:"],
  ["TSEnumBody", "{"],
  ["TSInterfaceBody", ";}{"],
  ["TSModuleBlock", ";}{"],
]);

const tokenBefore = (sourceCode: SourceCode, { comments: [comment] }: CommentUnit) =>
  comment && sourceCode.getTokenBefore(comment);

// U+2028, U+2029 and a lone carriage return end a `//` comment, so text after one becomes code.
export const isFixable = (sourceCode: SourceCode, unit: CommentUnit): boolean => {
  const token = tokenBefore(sourceCode, unit);
  const tokens = PLACES.get(sourceCode.getNodeByRangeIndex(unit.start)?.type ?? "");

  return (
    tokens !== undefined &&
    (!token || tokens.includes(token.value)) &&
    ownLines(sourceCode.text, unit) &&
    !/[\u2028\u2029]|\r(?!\n)/u.test(sourceCode.text.slice(unit.start, unit.end))
  );
};

const isBlank = (line: string | undefined): boolean => (line ?? "").trim() === "";

// True when the lines are the first in a block, a case or the file.
const isAtStart = (sourceCode: SourceCode, unit: CommentUnit, first: number): boolean => {
  const token = tokenBefore(sourceCode, unit);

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
