import { defineRule } from "vite-plus/lint/plugins";

import { commentUnits } from "../shared/comments.ts";

const NARRATION = [
  /\b(?:added|changed|done|fixed|removed|updated) as requested\b(?! by)/iu,
  /\bthe user asked\b/iu,
  /^(?:this \w+ (?:is|was) )?(?:generated|written) by (?:ai|chatgpt|claude|codex|copilot|gemini|gpt)\b/iu,
  /\b(?:agent|ai|chatgpt|claude|codex|copilot|gemini|gpt) wrote this\b/iu,
  /\bthis (?:file|module|function|class|test) (?:contains|defines|exports|handles|is responsible)\b/iu,
  /\b(?:let's|now we|we (?:then|first|next))\b/iu,
  /^next, /iu,
];

export const noNarrationCommentsRule = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow steps told as a story, and notes on who did the work." },
    messages: {
      narration:
        "This comment tells the steps or who did the work. Fix: say the why, the hazard or the link in one sentence, or delete it.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        for (const { lines, loc } of commentUnits(context.sourceCode)) {
          const text = lines.join(" ").trim();

          if (NARRATION.some((pattern) => pattern.test(text))) {
            context.report({ loc, messageId: "narration" });
          }
        }
      },
    };
  },
});
