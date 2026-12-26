import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, it } from "vite-plus/test";

export const INTERFACE_FILES = String.raw`/business/([^/]+)/\1\.ts$|/foundation/[^/]+\.ts$|/database/adapter\.ts$`;

export const ruleTester = (): RuleTester => {
  RuleTester.describe = describe;

  RuleTester.it = it;

  return new RuleTester();
};
