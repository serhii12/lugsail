import type { ESTree, SourceCode } from "vite-plus/lint/plugins";

import { type CommentUnit, commentUnits } from "./comments.ts";

// The first comment before the code with a blank line after it, so it is about the whole file.
export function fileHeader(
  sourceCode: SourceCode,
  program: ESTree.Program,
): CommentUnit | undefined {
  const start = program.body[0]?.start ?? 0;

  return commentUnits(sourceCode).find(
    ({ end }) => end <= start && /^[ \t\r]*\n[ \t\r]*\n/u.test(sourceCode.text.slice(end, start)),
  );
}
