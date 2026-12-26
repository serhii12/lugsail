import type { SourceCode } from "vite-plus/lint/plugins";

import { type CommentPart, lineStartOf, restOfLine } from "./comments.ts";

export interface Deletion {
  readonly kind: "restating" | "separator";
  readonly first: CommentPart;
  readonly last: CommentPart;
  // True when a comment line beside it stays.
  readonly partial: boolean;
}

export const mergeDeletions = (
  text: string,
  deletions: readonly Deletion[],
): readonly Deletion[] => {
  const merged: Deletion[] = [];

  for (const next of deletions) {
    const last = merged.at(-1);

    const together =
      last !== undefined &&
      last.last.ownLine &&
      next.first.ownLine &&
      text.slice(last.last.end, next.first.start).trim() === "";

    if (together) {
      merged[merged.length - 1] = {
        ...last,
        last: next.last,
        partial: last.partial || next.partial,
      };
    } else merged.push(next);
  }

  return merged;
};

// In these the formatter keeps one entry per line, with or without the comment.
const STABLE_PARENTS = new Set([
  "Program",
  "BlockStatement",
  "StaticBlock",
  "ClassBody",
  "ObjectExpression",
  "SwitchStatement",
  "SwitchCase",
  "TSEnumBody",
  "TSInterfaceBody",
  "TSModuleBlock",
  "TSTypeLiteral",
]);

const jsxParentOf = (sourceCode: SourceCode, part: CommentPart) => {
  const parent = sourceCode.getNodeByRangeIndex(part.comment.start)?.parent?.parent;

  if (!part.inJsx) return null;

  return parent?.type === "JSXElement" || parent?.type === "JSXFragment" ? parent : null;
};

const keepsLayout = (sourceCode: SourceCode, part: CommentPart): boolean => {
  if (part.inJsx) {
    const parent = jsxParentOf(sourceCode, part);

    return parent?.children.some((child) => child.type === "JSXElement") ?? false;
  }

  const node = sourceCode.getNodeByRangeIndex(part.comment.start);

  return node !== null && STABLE_PARENTS.has(node.type);
};

// The formatter allows no blank line at the start or the end of a block, a tag or the file.
const opensHere = (sourceCode: SourceCode, first: CommentPart, above: string): boolean => {
  const parent = jsxParentOf(sourceCode, first);

  if (parent === null) return above.trim() === "" || /[{[(]\s*$/u.test(above);

  const tag = parent.type === "JSXElement" ? parent.openingElement : parent.openingFragment;

  return above.slice(tag.end).trim() === "";
};

const endOfLineRange = (text: string, { first, last }: Deletion): [number, number] | null => {
  const endsLine = restOfLine(text, last.end).trim() === "";

  return endsLine ? [text.slice(0, first.start).trimEnd().length, last.end] : null;
};

const wholeLineRange = (
  sourceCode: SourceCode,
  { first, last }: Deletion,
): [number, number] | null => {
  const { text } = sourceCode;
  const from = lineStartOf(text, first.start);
  const to = last.end + restOfLine(text, last.end).length + 1;
  const above = text.slice(0, from);
  const below = text.slice(to);
  const opens = opensHere(sourceCode, first, above);
  const closes = /^\s*(?:$|[\])}]|<\/)/u.test(below);

  if (opens && closes && above.trim() !== "") return null;

  const blankAbove = /\n[^\S\n]*\n$/u.test(above);
  const blankBelow = /^(?:[^\S\n]*\n)*/u.exec(below)?.[0].length ?? 0;
  const start = closes && blankAbove ? above.trimEnd().length + 1 : from;
  const end = opens || blankAbove ? to + blankBelow : to;

  return [start, Math.min(end, text.length)];
};

// Null when the formatter, which runs before the fix, would reflow the code that is left.
export const deletionRange = (
  sourceCode: SourceCode,
  deletion: Deletion,
): [number, number] | null => {
  if (!deletion.partial && !keepsLayout(sourceCode, deletion.first)) return null;

  return deletion.first.ownLine
    ? wholeLineRange(sourceCode, deletion)
    : endOfLineRange(sourceCode.text, deletion);
};
