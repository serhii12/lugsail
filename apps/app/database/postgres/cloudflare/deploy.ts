import { canAsk } from "../../../hosting/cloudflare/cf.ts";
import type { DatabaseDeploy } from "../../cloudflare.ts";
import { APP_ROLE, migrate, migrationFiles, newestMigration } from "../migrations.ts";
import { operatorOn } from "../operator.ts";
import { roleProblems } from "./deploy-checks.ts";
import { hyperdriveProblems, missingHyperdrive } from "./hyperdrive-check.ts";
import { readOwnerUrl } from "./owner-url.ts";

export const deployOf = (id: string): DatabaseDeploy => ({
  missing: missingHyperdrive(id),

  secrets: ["DATABASE_OWNER_URL"],

  check: async (values) => {
    const owner = readOwnerUrl(values["DATABASE_OWNER_URL"]);

    // Always, because each run also checks the files that ran before, and takes back what the app role
    // may do with their list. With nothing new, it applies nothing.
    const migrateTo = newestMigration();

    if (!owner.ok) {
      return { problems: [owner.problem], notes: [], migrateTo };
    }

    const isMissing = missingHyperdrive(id) !== undefined;

    const problems = await Promise.all([
      roleProblems(owner.url, APP_ROLE),
      isMissing || !canAsk(values)
        ? []
        : hyperdriveProblems({ id, role: APP_ROLE, owner: owner.target }, values),
    ]);

    return {
      problems: problems.flat(),
      notes:
        isMissing || canAsk(values)
          ? []
          : [
              "Not checked: the Hyperdrive config. That needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
            ],
      migrateTo,
    };
  },

  migrate: async (env, print) => {
    const owner = readOwnerUrl(env["DATABASE_OWNER_URL"]);

    if (!owner.ok) {
      throw new Error(owner.problem);
    }

    const applied = await migrate(owner.url, migrationFiles()).catch((error: Error) => {
      throw new Error(`With DATABASE_OWNER_URL: ${error.message}`);
    });

    print(applied.length === 0 ? "No new migrations." : `Applied ${applied.join(", ")}.`);
  },

  operator: (values) => {
    const owner = readOwnerUrl(values["DATABASE_OWNER_URL"]);

    return owner.ok ? operatorOn(owner.url) : owner;
  },
});
