import { defineRule } from "vite-plus/lint/plugins";

import { commentUnits, hasText } from "../shared/comments.ts";

const DECLARED_NAME =
  /^\s*(?:(?:export|default|declare|abstract|async)\s+)*(?:const|let|var|function\*?|class|interface|type|enum)\s+(?!(?:enum|extends|implements)\b)([\p{L}\d_$]+)/u;

const wordsOf = (name: string): string =>
  name
    .replaceAll(/(\p{Ll}|\d)(\p{Lu})/gu, "$1 $2")
    .replaceAll(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replaceAll(/[\s_$]+/gu, " ")
    .trim()
    .toLowerCase();

export const noRestatingCommentsRule = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow a comment that is only the name on the next line." },
    messages: {
      restating:
        "This comment is only the name on the next line. Fix: delete it, or say why the code is there.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        for (const { alone, lines, loc } of commentUnits(context.sourceCode)) {
          const [text = "", ...rest] = lines.filter(hasText);
          const name = DECLARED_NAME.exec(context.sourceCode.lines[loc.end.line] ?? "")?.[1];

          if (!alone || rest.length > 0 || !/^[\p{L} ]+$/u.test(text)) continue;

          if (name !== undefined && wordsOf(text) === wordsOf(name)) {
            context.report({ loc, messageId: "restating" });
          }
        }
      },
    };
  },
});
