import { defineRule } from "vite-plus/lint/plugins";

import { reportRepairs } from "../shared/report-repairs.ts";

export const noJsdocWithoutTagsRule = defineRule({
  meta: {
    type: "suggestion",
    fixable: "code",
    docs: { description: "Disallow JSDoc blocks that carry no tag." },
    messages: {
      preamble:
        "This JSDoc block has no tag. Fix: use a `//` comment for a real why, or delete it.",
    },
  },
  createOnce: (context) => reportRepairs(context, "preamble"),
});
