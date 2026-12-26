import { defineRule, type SourceCode } from "vite-plus/lint/plugins";

import { deleteLines, isFixable, repeatsName, type TextFix } from "../shared/comment-fixes.ts";
import {
  type CommentUnit,
  commentUnits,
  hasText,
  isJsdoc,
  isPlainSeparator,
  isSeparator,
} from "../shared/comments.ts";

const TITLES = [
  /^(?:section|part|phase|step)\s+\d+(?:$|[:.)]\s|\s+[-–—]\s)/iu,
  /^#(?:end)?region\b/iu,
  // A title is a few words with no period. A sentence can start with an operator.
  /^([-=*#~_─━═])\1+\s+\p{Lu}[\p{L}\d]*(?: [\p{L}\d&]+){0,3}$/u,
  /^([-=*#~_─━═])\1+\s+\S.*\s\1{2,}$/u,
];

// Only the first line of a paragraph can be a title. A wrapped line can start with any word.
const hasTitle = ({ lines }: CommentUnit): boolean =>
  lines.some(
    (line, index) =>
      !hasText(lines[index - 1] ?? "") && TITLES.some((title) => title.test(line.trim())),
  );

// The first and last line of each run of separator lines, counted from the top of the comment.
const separatorRuns = ({ lines }: CommentUnit): readonly (readonly [number, number])[] => {
  const runs: [number, number][] = [];

  for (const [index, line] of lines.entries()) {
    const last = runs.at(-1);

    if (!isSeparator(line)) continue;

    if (last?.[1] === index - 1) last[1] = index;
    else runs.push([index, index]);
  }

  return runs;
};

const separatorsOf = (
  sourceCode: SourceCode,
  unit: CommentUnit,
): readonly { line: number; fix: TextFix | null }[] => {
  const { comments, lines, loc } = unit;
  const runs = separatorRuns(unit);
  const isBlock = comments.some(({ type }) => type === "Block");
  // The first and last line of a block also hold its marks, so they cannot go alone.
  const isEdge = runs.some(([first, last]) => first === 0 || last === lines.length - 1);
  const isPlain = lines.every((line) => !isSeparator(line) || isPlainSeparator(line));
  const { line } = loc.start;

  if (runs.length > 0 && (!isPlain || !isFixable(sourceCode, unit) || comments.some(isJsdoc))) {
    return [{ line, fix: null }];
  }

  if (isBlock && runs.length > 0 && !lines.some(hasText))
    return [{ line, fix: deleteLines(sourceCode, unit, [line, loc.end.line]) }];

  if (isBlock && isEdge) return [{ line, fix: null }];

  return runs.map(([first, last]) => ({
    line: line + first,
    fix: deleteLines(sourceCode, unit, [line + first, line + last]),
  }));
};

export const noSectionCommentsRule = defineRule({
  meta: {
    type: "suggestion",
    fixable: "code",
    docs: { description: "Disallow separator lines and section or phase titles." },
    messages: {
      separator: "This separator line says nothing. Fix: delete it.",
      section:
        "This comment is a title. Fix: delete it, or say the why in a sentence. Split the file or the function if it needs titles.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        const { sourceCode } = context;

        for (const unit of commentUnits(sourceCode)) {
          if (hasTitle(unit)) context.report({ loc: unit.loc, messageId: "section" });

          if (repeatsName(sourceCode, unit)) continue;

          for (const { line, fix } of separatorsOf(sourceCode, unit)) {
            context.report({
              loc: { line, column: unit.loc.start.column },
              messageId: "separator",
              fix: (fixer) => fix && fixer.replaceTextRange(fix.range, fix.text),
            });
          }
        }
      },
    };
  },
});
