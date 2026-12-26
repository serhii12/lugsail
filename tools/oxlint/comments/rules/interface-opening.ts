import { defineRule } from "vite-plus/lint/plugins";

import { fileHeader } from "../../anti-slop/shared/file-header.ts";
import { isInterfaceFile } from "../../anti-slop/shared/interface-files.ts";

const SENTENCE = /^\p{Lu}\S*(?:\s+\S+){2,}\.$/u;

export const interfaceOpeningRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Make an interface file open with a sentence about the feature." },
    messages: {
      missing:
        "An interface file opens with a comment. Fix: say what the feature is for in one plain sentence, then leave a blank line.",
      sentence:
        "The opening comment is not a sentence. Fix: start with a capital letter, use at least three words and end with a period.",
    },
  },
  createOnce(context) {
    return {
      Program(program) {
        if (!isInterfaceFile(context)) return;

        const header = fileHeader(context.sourceCode, program);

        if (header === undefined) {
          context.report({ loc: { line: 1, column: 0 }, messageId: "missing" });
        } else if (!SENTENCE.test(header.lines.join(" ").trim())) {
          context.report({ loc: header.loc, messageId: "sentence" });
        }
      },
    };
  },
});
