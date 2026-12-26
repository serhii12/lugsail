import type { ESTree, SourceCode } from "vite-plus/lint/plugins";

import { lastingUnits } from "./comment-repairs.ts";
import type { CommentUnit } from "./comments.ts";

// The comment about the whole file. One right above a statement is about that statement.
export function fileHeader(
  sourceCode: SourceCode,
  program: ESTree.Program,
): CommentUnit | undefined {
  const [first] = program.body;
  const end = first?.start ?? sourceCode.text.length;

  return lastingUnits(sourceCode).find(
    (unit) =>
      unit.end <= end &&
      (first?.type === "ImportDeclaration" ||
        /^[^\S\n]*\n[^\S\n]*(?:\n|$)/u.test(sourceCode.text.slice(unit.end))),
  );
}
