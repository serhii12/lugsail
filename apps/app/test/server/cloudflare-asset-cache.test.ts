import { build } from "vite-plus";
import { describe, expect, it } from "vite-plus/test";

import { assetCachePlugin } from "../../hosting/cloudflare/asset-cache-plugin.ts";

const ENTRY = "virtual:entry";

// Emitted last, so only the order of the rules can keep them inside the limit.
const SITE = ["site/y-10000001.css", "site/deep/y-10000002.js"];

const buildWith = async (count: number, more: ReadonlyArray<string> = []) => {
  const warnings: string[] = [];

  const files = [
    ...Array.from({ length: count }, (_, index) => `assets/x-${10_000_000 + index}.js`),
    ...SITE,
  ];

  const built = await build({
    configFile: false,
    logLevel: "silent",
    plugins: [
      {
        name: "made-files",
        resolveId: (id) => (id === ENTRY ? ENTRY : null),
        load: (id) => (id === ENTRY ? "export {};" : null),
        generateBundle() {
          const source = "# Not a rule\n/*\n  X-A: b\n\nhttps://app.example.com/*\n  X-C: d\n";

          this.emitFile({ type: "asset", fileName: "_headers", source });

          for (const fileName of [
            "assets/plain.js",
            "site/plain.css",
            "site/seven-1000001.css",
            "site/nine-100000001.css",
            "top-10000000.js",
            ...files,
            ...more,
          ]) {
            this.emitFile({ type: "asset", fileName, source: "" });
          }
        },
      },
      assetCachePlugin(),
    ],
    build: {
      write: false,
      rolldownOptions: {
        input: ENTRY,
        output: { entryFileNames: "entry.js" },
        onwarn: ({ message }) => void warnings.push(message),
      },
    },
  });

  const outputs = Array.isArray(built) ? built : "output" in built ? [built] : [];

  const headers = outputs
    .flatMap(({ output }) => output)
    .flatMap((file) =>
      file.type === "asset" && file.fileName === "_headers" ? [String(file.source)] : [],
    )
    .join("");

  return {
    files,
    warnings: warnings.filter((message) => message.includes("no long cache")),
    rules: headers.split("\n").filter((line) => /^(?:\/|https:)/u.test(line)),
  };
};

const OWN = ["/*", "https://app.example.com/*"];

const lineOf = (length: number): string => {
  const [start, end] = ["/site/", "-10000003.js"];

  return start + "z".repeat(length - start.length - end.length) + end;
};

describe("the cache rules of the build files", () => {
  it("are one for each file while there is room, with no warning", async () => {
    const { files, warnings, rules } = await buildWith(96);

    expect(rules.toSorted()).toEqual([...OWN, ...files.map((name) => `/${name}`)].toSorted());
    expect(warnings).toEqual([]);
  });

  it("stop at the limit of Cloudflare, and the build says how many files are left", async () => {
    const { warnings, rules } = await buildWith(150);

    expect(rules).toHaveLength(100);
    expect(rules).toEqual(expect.arrayContaining(SITE.map((name) => `/${name}`)));
    expect(warnings).toEqual([expect.stringContaining("no long cache: 54.")]);
    expect(warnings).toEqual([expect.stringContaining("at most 100 rules")]);
  });

  it("leave out a file whose line is too long for Cloudflare", async () => {
    const lines = [1_999, 2_000, 2_001].map(lineOf);

    const { files, warnings, rules } = await buildWith(
      1,
      lines.map((line) => line.slice(1)),
    );

    expect(lines.map(({ length }) => length)).toEqual([1_999, 2_000, 2_001]);
    expect(rules.toSorted()).toEqual(
      [...OWN, ...files.map((name) => `/${name}`), ...lines.slice(0, 2)].toSorted(),
    );
    expect(warnings).toEqual([expect.stringContaining("no long cache: 1.")]);
  });

  it.each(["*", ":", " ", "?", "#", "%", "\\"])(
    "leave out a file with %j in its name, which a rule reads as something else",
    async (sign) => {
      const { files, warnings, rules } = await buildWith(1, [`site/a${sign}b-10000003.js`]);

      expect(rules.toSorted()).toEqual([...OWN, ...files.map((name) => `/${name}`)].toSorted());
      expect(warnings).toEqual([expect.stringContaining("no long cache: 1.")]);
    },
  );
});
