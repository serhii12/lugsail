import type { Context } from "vite-plus/lint/plugins";

// One setting serves every comment rule: `settings.comments.interfaceFiles`.
// Without it no file is an interface file, so the header rule then reports them all.
export function isInterfaceFile({ filename, settings }: Context): boolean {
  const { comments } = settings;

  if (comments === undefined) return false;

  const pattern =
    comments !== null && typeof comments === "object" && !Array.isArray(comments)
      ? comments["interfaceFiles"]
      : undefined;

  if (typeof pattern !== "string") {
    throw new TypeError("settings.comments.interfaceFiles must be a regular expression string.");
  }

  return new RegExp(pattern, "u").test(filename.replaceAll("\\", "/"));
}
