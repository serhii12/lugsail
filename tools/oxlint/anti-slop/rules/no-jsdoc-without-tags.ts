import { defineRule, type SourceCode } from "vite-plus/lint/plugins";

import { isFixable, repeatsName, type TextFix } from "../shared/comment-fixes.ts";
import { type CommentUnit, commentUnits, isJsdoc } from "../shared/comments.ts";

const lineCommentsFix = (sourceCode: SourceCode, unit: CommentUnit): TextFix | null => {
  const [first = "", ...rest] = sourceCode.text.slice(unit.start + 3, unit.end - 2).split(/\r?\n/u);
  const isStarred = rest.every((line) => /^\s*(?:\*(?: |$)|$)/u.test(line));

  if (!unit.alone || !isStarred || !isFixable(sourceCode, unit)) return null;

  if (repeatsName(sourceCode, unit)) return null;

  const lines = [first.replace(/^ /u, ""), ...rest.map((line) => line.replace(/^\s*\*? ?/u, ""))]
    .join("\n")
    .replace(/^\s*\n/u, "")
    .trimEnd();

  const indent = sourceCode.lines[unit.loc.start.line - 1]?.slice(0, unit.loc.start.column) ?? "";

  const text = lines
    .split("\n")
    .map((line) => `// ${line}`.trimEnd())
    .join(`\n${indent}`);

  // The slash stays, because Oxlint drops a fix that touches the one before it.
  return lines.trim() === "" ? null : { range: [unit.start + 1, unit.end], text: text.slice(1) };
};

export const noJsdocWithoutTagsRule = defineRule({
  meta: {
    type: "suggestion",
    fixable: "code",
    docs: { description: "Disallow JSDoc blocks that carry no tag." },
    messages: {
      preamble:
        "This JSDoc block has no tag. Fix: use a `//` comment for a real why, or delete it.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        for (const unit of commentUnits(context.sourceCode)) {
          if (!unit.comments.some(isJsdoc)) continue;

          const fix = lineCommentsFix(context.sourceCode, unit);
          context.report({
            loc: unit.loc,
            messageId: "preamble",
            fix: (fixer) => fix && fixer.replaceTextRange(fix.range, fix.text),
          });
        }
      },
    };
  },
});
