import { relative } from "node:path";

import type { PluginOption } from "vite-plus";

import { APP_DIR, updateCatalogs } from "./messages.ts";

// Keeps the generated file right in a build and while the dev server runs.
export const messagesPlugin = (): PluginOption => ({
  name: "messages",
  buildStart() {
    updateCatalogs();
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
