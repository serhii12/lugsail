import { defineRule } from "vite-plus/lint/plugins";

import { commentUnits } from "../../anti-slop/shared/comments.ts";

const PROCESS = [
  /\b(?:acceptance (?:checks?|criteria)|review findings?|fix rounds?|the reviewers?|the review (?:said|found|asked))\b/iu,
  /\btickets?\s+[A-Z]?\d+[a-z]?\b/iu,
  // S3 is the storage service, never a finding. Another bare ID can be a point on a curve, so it needs
  // a word before it.
  /\b(?:findings?|fix(?:es|ed)|clos(?:es|ed))\s+(?:P|S(?!3\b))\d{1,2}\b/iu,
  /\((?:P|S(?!3\b))\d{1,2}\)|^(?:P|S(?!3\b))\d{1,2}\.?$/u,
];

export const noProcessCommentsRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow comments that name a finding, a ticket or the work process." },
    messages: {
      process:
        "This comment names a finding, a ticket or the review. The code outlives them, so a reader cannot follow it. Fix: say the why in its own words, or delete the comment.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        for (const unit of commentUnits(context.sourceCode)) {
          const text = unit.lines
            .join(" ")
            .replaceAll(/\w+:\/\/\S+/gu, "")
            .trim();

          if (PROCESS.some((pattern) => pattern.test(text))) {
            context.report({ loc: unit.loc, messageId: "process" });
          }
        }
      },
    };
  },
});
