import { expect, it } from "vite-plus/test";

import { transactionProblems } from "../../database/transaction-rules.ts";
import { migrationProblems } from "../../scripts/migration-rules.ts";
import { createApp } from "../../src/server/app/app.ts";
import type { ServicesFactory } from "../../src/server/app/services.ts";
import { accountsSql } from "../support/doc-sql.ts";
import { jsonOf } from "../support/http.ts";
import { PROVIDER } from "../support/idp.ts";
import { requestsTo } from "../support/requests.ts";
import { testApp } from "../support/server.ts";

export interface OldDatabase {
  readonly services: ServicesFactory;
  // Past every rule of the app role and of the row security.
  readonly run: (statement: string) => Promise<ReadonlyArray<object>>;
  // Adds a migration after the ones that are there.
  readonly convert: (sql: string) => Promise<ReadonlyArray<string>>;
  readonly addTenants: (own: string, shared: string) => Promise<void>;
  // How this database writes the time of now.
  readonly now: string;
  // A text that only the conversion for this database has.
  readonly mark: string;
}

const [OWN, SHARED] = [crypto.randomUUID(), crypto.randomUUID()];

// The one-time conversion of docs/accounts.md, on rows of a project that had users.
export const userIdConversionContract = (database: () => OldDatabase) =>
  it("keeps each person of a project from before our own user IDs, with their tenants", async () => {
    const { services, run, convert, addTenants, now, mark } = database();
    const conversion = accountsSql([mark], { "<issuer>": PROVIDER.issuer });

    expect([...migrationProblems(conversion), ...transactionProblems(conversion)]).toEqual([]);

    await addTenants(OWN, SHARED);
    await run(
      `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at)
       VALUES ('old-session', 'old|ana', ${now}, ${now})`,
    );

    await convert(conversion);

    const { dependencies, idp } = testApp();
    const { send, signIn } = requestsTo(createApp({ ...dependencies, services }), idp);

    const tenantsOf = async (subject: string) => {
      const { jar } = await signIn(subject);
      const headers = { cookie: jar.header() };

      const { tenants } = await jsonOf<{
        tenants: ReadonlyArray<{ id: string; role: string; personal: boolean }>;
      }>(await send("/api/v1/tenants", { headers }));

      return Object.fromEntries(tenants.map(({ id, role, personal }) => [id, [role, personal]]));
    };

    expect(await tenantsOf("old|ana")).toEqual({
      [OWN]: ["owner", true],
      [SHARED]: ["owner", false],
    });
    expect(await tenantsOf("old|bob")).toMatchObject({ [SHARED]: ["member", false] });
    expect(await run("SELECT 1 AS n FROM sessions WHERE id_hash = 'old-session'")).toEqual([]);
    expect(
      await run("SELECT DISTINCT user_id FROM audit_events WHERE user_id = 'old|ana'"),
    ).toEqual([{ user_id: "old|ana" }]);
  });
