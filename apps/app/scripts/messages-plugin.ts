import { relative } from "node:path";

import type { PluginOption } from "vite-plus";

import { APP_DIR, updateCatalogs } from "./messages.ts";

// Keeps the generated file right in a build and while the dev server runs.
export const messagesPlugin = (): PluginOption => ({
  name: "messages",
  buildStart() {
    updateCatalogs();
  },
  // Vite sends JSON to the browser as JavaScript in dev, but leaves the `with` of an import() there, and
  // the browser then refuses the file.
  transform(code, id) {
    return this.environment.mode === "dev" && id.endsWith("/catalogs.gen.ts")
      ? code.replaceAll(', { with: { type: "json" } }', "")
      : undefined;
  },
  watchChange(id) {
    if (!/^messages[/\\][^/\\]+\.json$/u.test(relative(APP_DIR, id))) {
      return;
    }

    try {
      updateCatalogs();
    } catch (error) {
      this.warn(String(error));
    }
  },
});
