// React Doctor: React-specific checks that the linter does not cover. `vp run check` runs
// it. Build output and generated files are not source, so they are skipped.
import { defineConfig } from "react-doctor/api";

export default defineConfig({
  ignore: {
    files: [".cloudflare/**", "dist/**", "src/client/routeTree.gen.ts", "playwright-report/**"],
    // only: postgres
    // Runs the migration files of this repo. Their text is SQL, so nothing can bind it.
    overrides: [
      {
        files: ["database/postgres/migrations.ts"],
        rules: ["react-doctor/raw-sql-injection-risk"],
      },
    ],
    // end
  },
  // Warnings in these areas fail CI too.
  categories: {
    Security: "error",
    Bugs: "error",
  },
});
