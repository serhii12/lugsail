import { defineRule } from "vite-plus/lint/plugins";

import { commentUnits, hasText } from "../../anti-slop/shared/comments.ts";
import { isInterfaceFile } from "../../anti-slop/shared/interface-files.ts";

const MAX_LINES = 2;

export const maxCommentLinesRule = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Limit the text of a comment, except in an interface file." },
    messages: {
      long: "This comment has {{count}} lines of text and the limit is {{max}}. Fix: keep the one reason that matters. Make the code simpler, or move the rest to a decision record.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        if (isInterfaceFile(context)) return;

        for (const { lines, loc } of commentUnits(context.sourceCode)) {
          const count = lines.filter(hasText).length;

          if (count > MAX_LINES) {
            const data = { count: String(count), max: String(MAX_LINES) };
            context.report({ loc, messageId: "long", data });
          }
        }
      },
    };
  },
});
