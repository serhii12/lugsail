import { join } from "node:path";

import { build, type PluginOption } from "vite-plus";

const APP_DIR = join(import.meta.dirname, "../..");

export const MAIN = "main.js";

// Builds one Worker in memory, for Miniflare. `input` is a file of the app, or a module of a plugin.
export const bundleWorker = async (input: string, plugins: PluginOption[], migration: string) => {
  const built = await build({
    configFile: false,
    root: APP_DIR,
    logLevel: "error",
    define: { NEWEST_MIGRATION: JSON.stringify(migration) },
    plugins,
    ssr: { noExternal: true, target: "webworker" },
    build: {
      ssr: true,
      write: false,
      rolldownOptions: {
        input,
        external: [/^cloudflare:/u, /^node:/u],
        output: { entryFileNames: MAIN },
      },
    },
  });

  const outputs = Array.isArray(built) ? built : "output" in built ? [built] : [];

  return Object.fromEntries(
    outputs
      .flatMap(({ output }) => output)
      .flatMap((file) =>
        file.type === "chunk"
          ? [[file.fileName, { type: "esm" as const, contents: file.code }] as const]
          : [],
      ),
  );
};
