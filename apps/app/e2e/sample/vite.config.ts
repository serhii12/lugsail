import stylex from "@stylexjs/unplugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

import { testLanguagesPlugin } from "../../scripts/messages-plugin.ts";

// A page for the browser tests, next to the built app, so it gets the same Worker and headers.
export default defineConfig({
  root: import.meta.dirname,
  base: "/sample/",
  plugins: [
    testLanguagesPlugin(),
    stylex({ useCSSLayers: true, dev: false, runtimeInjection: false }),
    react(),
  ],
  build: {
    outDir: "../../.cloudflare/output/v1/workers/default/assets/sample",
    emptyOutDir: true,
  },
});
