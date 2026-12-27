import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { Plugin } from "vite-plus";

const SETTINGS = join(import.meta.dirname, "../../settings.ts");

// The Cloudflare plugin hides every file that cloudflare.config.ts imports from the dev server, and
// the pages and the Worker need this one too. It holds no secret.
export const settingsPlugin = (): Plugin => ({
  name: "settings",
  apply: "serve",
  load: (id) => (id === SETTINGS ? readFile(SETTINGS, "utf8") : undefined),
});
