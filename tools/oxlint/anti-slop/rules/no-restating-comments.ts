import { defineRule } from "vite-plus/lint/plugins";

import { deleteLines, isFixable, repeatsName } from "../shared/comment-fixes.ts";
import { commentUnits } from "../shared/comments.ts";

export const noRestatingCommentsRule = defineRule({
  meta: {
    type: "suggestion",
    fixable: "code",
    docs: { description: "Disallow a comment that is only the name on the next line." },
    messages: {
      restating:
        "This comment is only the name on the next line. Fix: delete it, or say why the code is there.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        const { sourceCode } = context;

        for (const unit of commentUnits(sourceCode)) {
          const isLines = unit.comments.every(({ type }) => type === "Line");

          if (!isLines || !repeatsName(sourceCode, unit)) continue;

          const { start, end } = unit.loc;

          const fix = isFixable(sourceCode, unit)
            ? deleteLines(sourceCode, unit, [start.line, end.line])
            : null;

          context.report({
            loc: unit.loc,
            messageId: "restating",
            fix: (fixer) => fix && fixer.replaceTextRange(fix.range, fix.text),
          });
        }
      },
    };
  },
});
