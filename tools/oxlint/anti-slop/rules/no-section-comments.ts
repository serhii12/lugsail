import { defineRule } from "vite-plus/lint/plugins";

import { lastingUnits } from "../shared/comment-repairs.ts";
import { type CommentUnit, isSeparator } from "../shared/comments.ts";
import { reportRepairs } from "../shared/report-repairs.ts";

const TITLES = [
  /^(?:section|part|phase|step)\s+\d+\b/iu,
  /^#(?:end)?region\b/iu,
  /^#{2,6}\s+\S/u,
  /^[-=_*#~+/]{3,}\s*[^\s\-=_*#~+/]/u,
  /^[─━═—]+\s*[^\s─━═—]/u,
  /^([-=~+#])\1+\s.*\s\1{2,}$/u,
];

// Only the first line of a paragraph can be a title. A wrapped line can start with any word.
const hasTitle = ({ parts }: CommentUnit): boolean => {
  const lines = parts.flatMap((part) => part.lines);

  return lines.some((line, index) => {
    const above = lines[index - 1] ?? "";

    return (above === "" || isSeparator(above)) && TITLES.some((title) => title.test(line));
  });
};

export const noSectionCommentsRule = defineRule({
  meta: {
    type: "suggestion",
    fixable: "code",
    docs: { description: "Disallow separator lines and section or phase titles." },
    messages: {
      separator: "This separator line says nothing. Fix: delete it.",
      section:
        "This comment is a title. Fix: delete it, or say the why in a sentence. Split the file or the function if it needs titles.",
    },
  },
  createOnce(context) {
    const repairs = reportRepairs(context, "separator");

    return {
      Program(program) {
        repairs.Program?.(program);

        for (const unit of lastingUnits(context.sourceCode)) {
          if (hasTitle(unit)) context.report({ loc: unit.loc, messageId: "section" });
        }
      },
    };
  },
});
