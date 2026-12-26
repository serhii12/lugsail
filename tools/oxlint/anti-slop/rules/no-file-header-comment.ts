import { defineRule } from "vite-plus/lint/plugins";

import { fileHeader } from "../shared/file-header.ts";
import { isInterfaceFile } from "../shared/interface-files.ts";

export const noFileHeaderCommentRule = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow a comment about the file, except in an interface file." },
    messages: {
      header:
        "This file header is not allowed here. Fix: move a real reason next to the code it is about. Delete the rest, and let the names explain the file.",
    },
  },
  createOnce(context) {
    return {
      Program(program) {
        const header = fileHeader(context.sourceCode, program);

        if (header === undefined || isInterfaceFile(context)) return;

        context.report({ loc: header.loc, messageId: "header" });
      },
    };
  },
});
