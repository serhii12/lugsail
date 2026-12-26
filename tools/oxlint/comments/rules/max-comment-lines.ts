import { defineRule } from "vite-plus/lint/plugins";

import { lastingUnits } from "../../anti-slop/shared/comment-repairs.ts";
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

        for (const { loc, text } of lastingUnits(context.sourceCode)) {
          if (text.length > MAX_LINES) {
            const data = { count: String(text.length), max: String(MAX_LINES) };
            context.report({ loc, messageId: "long", data });
          }
        }
      },
    };
  },
});
