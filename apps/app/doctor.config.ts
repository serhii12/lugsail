// React Doctor: React-specific checks that the linter does not cover. Runs in CI with
// --blocking error. Build output and generated files are not source, so they are skipped.
import { defineConfig } from "react-doctor/api";

export default defineConfig({
  ignore: {
    files: [".cloudflare/**", "dist/**", "src/client/routeTree.gen.ts", "playwright-report/**"],
  },
  // Warnings in these areas fail CI too.
  categories: {
    Security: "error",
    Bugs: "error",
  },
});
