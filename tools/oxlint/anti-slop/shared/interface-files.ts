import type { Context } from "vite-plus/lint/plugins";

import { projectPath } from "../../project-path.ts";

// One setting serves every comment rule: `settings.comments.interfaceFiles`, matched from the root.
// Without it no file is an interface file, so the header rule then reports them all.
export function isInterfaceFile(context: Context): boolean {
  const { comments } = context.settings;

  if (comments === undefined) return false;

  const pattern =
    comments !== null && typeof comments === "object" && !Array.isArray(comments)
      ? comments["interfaceFiles"]
      : undefined;

  if (typeof pattern !== "string") {
    throw new TypeError("settings.comments.interfaceFiles must be a regular expression string.");
  }

  return new RegExp(pattern, "u").test(projectPath(context));
}
