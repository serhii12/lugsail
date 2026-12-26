import { defineRule } from "vite-plus/lint/plugins";

import { reportRepairs } from "../shared/report-repairs.ts";

export const noRestatingCommentsRule = defineRule({
  meta: {
    type: "suggestion",
    fixable: "code",
    docs: { description: "Disallow a comment that only repeats the code." },
    messages: {
      restating:
        "This comment repeats the code. Fix: delete it. Keep only a why, a hazard or a link between two places.",
    },
  },
  createOnce: (context) => reportRepairs(context, "restating"),
});
