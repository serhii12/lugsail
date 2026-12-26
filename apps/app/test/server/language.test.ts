import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { closestLanguage } from "../../src/language/language.ts";

describe("closestLanguage", () => {
  it.each([
    ["the exact file before the first one", ["es-AR", "es"], ["es"], "es"],
    ["no region before another region", ["es-AR", "es"], ["es-MX"], "es"],
    ["the region in the short code of a script", ["zh-HK", "zh-TW"], ["zh-Hant-TW"], "zh-TW"],
    ["the region of most readers", ["en-AU", "en-US"], ["en-GB"], "en-US"],
    ["the first by name, not by place", ["es-MX", "es-AR"], ["es-PR"], "es-AR"],
    ["never another script", ["zh-SG"], ["zh-Hant"], undefined],
    ["the next wanted one", ["es"], ["", "not a language", "de", "es"], "es"],
  ])("takes %s", (_rule, offered, wanted, expected) => {
    expect(closestLanguage(offered, wanted)).toBe(expected);
  });
});

// Vite reads JSON without the import attribute that Node needs.
it("loads texts in plain Node, for a script that makes pages", () => {
  const script = `
    import { loadCatalog, translatorFor } from "./src/language/language.ts";
    translatorFor(await loadCatalog("en"))("app.name");
  `;

  const { stderr } = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
    cwd: join(import.meta.dirname, "../.."),
    encoding: "utf8",
  });

  expect(stderr).toBe("");
});
