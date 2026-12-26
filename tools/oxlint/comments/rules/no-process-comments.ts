import { defineRule } from "vite-plus/lint/plugins";

import { commentUnits } from "../../anti-slop/shared/comments.ts";

const PROCESS = [
  /\b(?:acceptance (?:checks?|criteria)|review findings?|fix rounds?|the reviewers?|the review (?:said|found|asked))\b/iu,
  /\b(?:findings?|tickets?)\s+[A-Z]?\d+[a-z]?\b/iu,
  // The IDs of review findings. The third S is left out, because it is a storage service.
  /(?<![\w/.-])(?:S[124-9]|P[1-9])(?![\w-]|\.\w)/u,
  // The numbers of tickets: two digits and a letter.
  /(?<![\w/.:-])0\d[a-d](?![\w-]|\.\w)/u,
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
          const text = unit.text.join(" ");

          if (PROCESS.some((pattern) => pattern.test(text))) {
            context.report({ loc: unit.loc, messageId: "process" });
          }
        }
      },
    };
  },
});
