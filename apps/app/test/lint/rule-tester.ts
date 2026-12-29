import { Schema } from "effect";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, it } from "vite-plus/test";

import config from "../../../../vite.config.ts";

const decodeSettings = Schema.decodeUnknownSync(
  Schema.Struct({ comments: Schema.Struct({ interfaceFiles: Schema.String }) }),
);

export const INTERFACE_FILES = decodeSettings(config.lint?.settings).comments.interfaceFiles;

const checkout =
  (cwd: string, separator = "/", app = "app") =>
  (path: string) => ({ cwd, filename: ["apps", app, ...path.split("/")].join(separator) });

// Folders of a person whose names are also names in this project.
export const CHECKOUTS = [
  checkout("/tmp/test/lugsail"),
  checkout("/tmp/database/lugsail"),
  checkout("/tmp/src/lugsail"),
  checkout(String.raw`C:\test\lugsail`, "\\"),
  checkout(String.raw`C:\database\lugsail`, "\\"),
];

export const OTHER_APP = checkout("/repo", "/", "other");

export const ruleTester = (): RuleTester => {
  RuleTester.describe = describe;

  RuleTester.it = it;

  return new RuleTester();
};
