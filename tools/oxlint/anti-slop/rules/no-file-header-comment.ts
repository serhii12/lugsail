import { posix } from "node:path";

import { defineRule } from "vite-plus/lint/plugins";

import { commentUnits } from "../shared/comments.ts";
import { fileHeader } from "../shared/file-header.ts";
import { isInterfaceFile } from "../shared/interface-files.ts";

const LAYER = /^(?:app|foundation|client|business)(?:\/\w+)?:/u;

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
        if (isInterfaceFile(context)) return;

        const { filename, sourceCode } = context;
        const [first] = program.body;

        // A comment right above the first import is about that import, unless it names the file.
        const aboutFile = commentUnits(sourceCode).find(
          ({ end, lines: [line = ""] }) =>
            first?.type === "ImportDeclaration" &&
            end <= first.start &&
            (LAYER.test(line) || line.includes(posix.basename(filename.replaceAll("\\", "/")))),
        );

        const header = fileHeader(sourceCode, program) ?? aboutFile;

        if (header !== undefined) context.report({ loc: header.loc, messageId: "header" });
      },
    };
  },
});
