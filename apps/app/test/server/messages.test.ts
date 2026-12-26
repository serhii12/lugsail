import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { updateCatalogs } from "../../scripts/messages.ts";

let app: string;

const put = (path: string, text: string) => writeFileSync(join(app, path), text);
const generated = () => readFileSync(join(app, "src/language/catalogs.gen.ts"), "utf8");

beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), "messages-"));
  mkdirSync(join(app, "messages"));
  mkdirSync(join(app, "src/language"), { recursive: true });
  put("messages/en.json", '{ "home": { "title": "Home" } }');
  updateCatalogs(app);
});

afterEach(() => {
  rmSync(app, { recursive: true, force: true });
});

describe("the generated catalogs", () => {
  it("have each language that has a file, with its direction and its own import", () => {
    put("messages/ar.json", '{ "home": { "title": "الرئيسية" } }');

    expect(updateCatalogs(app)).toBe("stale");
    expect(generated()).toContain(
      '"ar": { direction: "rtl" as const, load: () => import("../../messages/ar.json") as Texts },\n  "en": { direction: "ltr" as const, load: () => import("../../messages/en.json") as Texts },',
    );
  });

  it("type the keys and placeholders from the English text", () => {
    expect(generated()).toContain('"title": "Home"');
  });

  it("say when they were already right", () => {
    expect(updateCatalogs(app)).toBe("current");
  });

  it("are not written from files with a problem", () => {
    const before = generated();

    put("messages/es.json", "{}");

    expect(() => updateCatalogs(app)).toThrow('messages/es.json: "home.title" is missing.');
    expect(generated()).toBe(before);
  });

  it.each([
    ["{ oops", "messages/es.json is not valid JSON"],
    ['{ "home": { "title": 5 } }', "messages/es.json may only have texts and groups of texts"],
  ])("name the file that holds %s", (text, message) => {
    put("messages/es.json", text);

    expect(() => updateCatalogs(app)).toThrow(message);
  });
});
