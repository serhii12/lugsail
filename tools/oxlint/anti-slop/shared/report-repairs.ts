import type { Context, VisitorWithHooks } from "vite-plus/lint/plugins";

import { type RepairKind, commentRepairs } from "./comment-repairs.ts";

// Reports each repair of one kind. The kind is also the message ID of the rule.
export function reportRepairs(context: Context, kind: RepairKind): VisitorWithHooks {
  return {
    Program() {
      for (const repair of commentRepairs(context.sourceCode)) {
        if (repair.kind !== kind) continue;

        const { fix, loc } = repair;
        context.report({
          loc,
          messageId: kind,
          fix: (fixer) => (fix === null ? null : fixer.replaceTextRange(fix.range, fix.text)),
        });
      }
    },
  };
}
