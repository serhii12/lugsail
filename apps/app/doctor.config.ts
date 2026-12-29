import { defineConfig } from "react-doctor/api";

export default defineConfig({
  ignore: {
    files: [".cloudflare/**", "dist/**", "src/client/routeTree.gen.ts", "playwright-report/**"],
    // only: postgres
    // The text of a migration file is SQL, so nothing can bind it.
    overrides: [
      {
        files: ["database/postgres/migrations.ts"],
        rules: ["react-doctor/raw-sql-injection-risk"],
      },
    ],
    // end
  },
  categories: {
    Security: "error",
    Bugs: "error",
  },
});
