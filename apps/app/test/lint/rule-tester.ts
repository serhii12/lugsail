import { Schema } from "effect";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, it } from "vite-plus/test";

import config from "../../../../vite.config.ts";

const decodeSettings = Schema.decodeUnknownSync(
  Schema.Struct({ comments: Schema.Struct({ interfaceFiles: Schema.String }) }),
);

export const INTERFACE_FILES = decodeSettings(config.lint?.settings).comments.interfaceFiles;

export const ruleTester = (): RuleTester => {
  RuleTester.describe = describe;

  RuleTester.it = it;

  return new RuleTester();
};
