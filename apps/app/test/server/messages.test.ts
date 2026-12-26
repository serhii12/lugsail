import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { updateCatalogs } from "../../scripts/messages.ts";

let app: string;

const put = (path: string, text: string) => writeFileSync(join(app, path), text);

beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), "messages-"));
  mkdirSync(join(app, "messages"));
  mkdirSync(join(app, "src/language"), { recursive: true });
  put("messages/en.json", '{ "a": "x" }');
});

afterEach(() => {
  rmSync(app, { recursive: true, force: true });
});

describe("the generated catalogs", () => {
  it("are stale after a new file, until they are written", () => {
    updateCatalogs(app);
    put("messages/ja.json", '{ "a": "x" }');

    expect(updateCatalogs(app, false)).toBe("stale");
    updateCatalogs(app);
    expect(updateCatalogs(app, false)).toBe("current");
  });

  it("refuse a repeated key, because JSON.parse drops the first text in silence", () => {
    put(
      "messages/en.json",
      '{ "a": "{ \\"b\\": }", "g": { "a": "x", "b": "x" }, "\\u0067": { "a": "x" } }',
    );

    expect(() => updateCatalogs(app)).toThrow('has "g" twice');
  });
});
