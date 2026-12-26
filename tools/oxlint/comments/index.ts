import { eslintCompatPlugin } from "vite-plus/lint/plugins";

import { interfaceOpeningRule } from "./rules/interface-opening.ts";
import { maxCommentLinesRule } from "./rules/max-comment-lines.ts";
import { noProcessCommentsRule } from "./rules/no-process-comments.ts";

export default eslintCompatPlugin({
  meta: { name: "comments" },
  rules: {
    "interface-opening": interfaceOpeningRule,
    "max-comment-lines": maxCommentLinesRule,
    "no-process-comments": noProcessCommentsRule,
  },
});
