// The dev server runs a file again after an edit, while declare.ts stays loaded.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createServer, isRunnableDevEnvironment } from "vite";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { Action } from "../../src/server/business/action/action.ts";

const APP = join(import.meta.dirname, "../..");

// Inside the app, so that Vite watches it and finds the packages.
const folder = mkdtempSync(join(APP, "node_modules/.reload-"));
const file = join(folder, "feature.ts");

const write = (does: string) => {
  writeFileSync(
    file,
    `import { action, noInput } from "/src/server/business/action/action.ts";
     export { declaredActions } from "/src/server/business/action/action.ts";
     export const it = action({ name: "show_result", does: "${does}", allowed: "anyone",
       input: noInput, output: noInput, refuses: [] });`,
  );
};

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

interface Feature {
  readonly it: Action;
  readonly declaredActions: () => ReadonlySet<Action>;
}

it("runs a file that declares an action again after an edit, and keeps only the new action", async () => {
  write("First.");

  const server = await createServer({
    configFile: false,
    root: APP,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, ws: false },
  });

  try {
    const { ssr } = server.environments;

    if (ssr === undefined || !isRunnableDevEnvironment(ssr)) {
      throw new Error("Vite has no runner for the server.");
    }

    const load = () => ssr.runner.import<Feature>(file);
    const first = await load();

    write("Second.");
    // By hand: the time that a file watcher takes is not what this test is about.
    ssr.moduleGraph.onFileChange(file);

    const second = await vi.waitFor(async () => {
      const loaded = await load();

      expect(loaded.it.does).toBe("Second.");

      return loaded;
    });

    expect([...second.declaredActions()]).toEqual([second.it]);
    expect(second.declaredActions).toBe(first.declaredActions);
  } finally {
    await server.close();
  }
});
