import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { INTERFACE_FILES } from "./rule-tester.ts";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

const COMMENT_RULES = [
  "anti-slop/no-file-header-comment",
  "anti-slop/no-jsdoc-without-tags",
  "anti-slop/no-narration-comments",
  "anti-slop/no-restating-comments",
  "anti-slop/no-section-comments",
  "comments/interface-opening",
  "comments/max-comment-lines",
  "comments/no-process-comments",
];

const CONFIG = {
  lint: {
    categories: { correctness: "off" },
    jsPlugins: ["anti-slop", "comments"].map((name) => ({
      name,
      specifier: join(REPO, `tools/oxlint/${name}/index.ts`),
    })),
    settings: { comments: { interfaceFiles: INTERFACE_FILES } },
    rules: Object.fromEntries(COMMENT_RULES.map((rule) => [rule, "error"])),
  },
  fmt: { printWidth: 100 },
};

// A folder outside the repo with only the comment rules on, and the real `vp` to run in it.
export const openSampleFolder = () => {
  const folder = mkdtempSync(join(tmpdir(), "comment-rules-"));

  const write = (name: string, code: string) => {
    const path = join(folder, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, code);
  };

  write("package.json", '{ "name": "sample", "private": true, "type": "module" }');
  write("vite.config.ts", `export default ${JSON.stringify(CONFIG)};`);

  return {
    write,
    read: (name: string) => readFileSync(join(folder, name), "utf8"),
    remove: () => rmSync(folder, { recursive: true, force: true }),
    vp: (...args: readonly string[]) => {
      // With `CI` set, the linter colors its output, and the codes sit inside the text a test reads.
      const { CI: _ci, ...env } = process.env;

      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [join(REPO, "node_modules/vite-plus/bin/vp"), ...args],
        {
          cwd: folder,
          encoding: "utf8",
          maxBuffer: 256 * 1024 * 1024,
          env,
        },
      );

      return { status, output: stdout + stderr };
    },
  };
};
