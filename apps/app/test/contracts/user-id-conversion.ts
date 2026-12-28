import { beforeAll, expect, it } from "vite-plus/test";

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
  // Its name in the marks of the guide.
  readonly part: string;
  readonly services: ServicesFactory;
  // Past every rule of the app role and of the row security.
  readonly run: (statement: string) => Promise<ReadonlyArray<object>>;
  // As the role that owns the tables. Takes more than one statement where the guide has them.
  readonly runAsOwner: (statements: string) => Promise<ReadonlyArray<object>>;
  // Adds a migration after the ones that are there.
  readonly convert: (sql: string) => Promise<ReadonlyArray<string>>;
  readonly addTenants: (own: string, shared: string) => Promise<void>;
  // How this database writes the time of now.
  readonly now: string;
  // And of a time that is far away.
  readonly later: string;
}

const [OWN, SHARED] = [crypto.randomUUID(), crypto.randomUUID()];

// Not plain ASCII, so the new release takes it from no provider.
const REFUSED = "old|zo\u00EB";

const ENDED = ["sessions", "login_attempts", "idempotency_keys"] as const;

const addMember = (userId: string) =>
  `INSERT INTO members (tenant_id, user_id, role) VALUES ('${SHARED}', '${userId}', 'member')`;

const removeMember = (userId: string) => `DELETE FROM members WHERE user_id = '${userId}'`;

// The one-time conversion of docs/accounts.md, on rows of a project that had users. Call it in a
// `describe` of its own: every test there finds the database as it is after the conversion.
export const userIdConversionContract = (database: () => OldDatabase) => {
  // Wrong until the set-up ran.
  let refused: ReadonlyArray<object> = [{}];
  let refusedLater: ReadonlyArray<object> = [{}];
  let before: ReadonlyArray<number> = [];
  let after: ReadonlyArray<number> = [];

  const block = (mark: string) =>
    accountsSql([mark], { "<issuer>": PROVIDER.issuer }, database().part);

  const conversion = () => block("DELETE FROM login_attempts");

  const rowsToEnd = () =>
    Promise.all(
      ENDED.map(async (table) => (await database().run(`SELECT 1 AS n FROM ${table}`)).length),
    );

  beforeAll(async () => {
    const { run, runAsOwner, convert, addTenants, now, later } = database();

    await addTenants(OWN, SHARED);
    await Promise.all(
      [
        `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at)
         VALUES ('old-session', 'old|ana', ${now}, ${now})`,
        `INSERT INTO login_attempts (state, nonce, code_verifier, return_to, expires_at)
         VALUES ('old-attempt', 'n', 'v', '/home', ${later})`,
        `INSERT INTO idempotency_keys
           (user_id, request_key, fingerprint, claim_id, claimed_at, body)
         VALUES ('old|ana', 'old-key', 'f', '${crypto.randomUUID()}', ${now},
           '{"userId":"old|bob"}')`,
      ].map(run),
    );
    before = await rowsToEnd();

    await run(addMember(REFUSED));
    refused = await runAsOwner(block("AS refused"));
    await run(removeMember(REFUSED));
    refusedLater = await runAsOwner(block("AS refused"));

    await convert(conversion());
    // Now, because the app clears what expired, and that would hide a row that stayed.
    after = await rowsToEnd();
  }, 30_000);

  it("is a migration that the checks of a release let through", () => {
    expect([...migrationProblems(conversion()), ...transactionProblems(conversion())]).toEqual([]);
  });

  it("keeps each person of a project from before our own user IDs, with their tenants", async () => {
    const { services, run } = database();
    const { dependencies, idp } = testApp();
    const { send, signIn, whoIs } = requestsTo(createApp({ ...dependencies, services }), idp);

    const tenantsOf = async (subject: string) => {
      const { jar } = await signIn(subject);
      const headers = { cookie: jar.header() };

      const me = await whoIs(headers);

      const { tenants } = await jsonOf<{
        tenants: ReadonlyArray<{ id: string; role: string; personalOf: string | null }>;
      }>(await send("/api/v1/tenants", { headers }));

      return Object.fromEntries(
        tenants.map(({ id, role, personalOf }) => [id, [role, personalOf === me]]),
      );
    };

    expect(await tenantsOf("old|ana")).toEqual({
      [OWN]: ["owner", true],
      [SHARED]: ["owner", false],
    });
    expect(await tenantsOf("old|bob")).toMatchObject({ [SHARED]: ["member", false] });
    expect(
      await run("SELECT DISTINCT user_id FROM audit_events WHERE user_id = 'old|ana'"),
    ).toEqual([{ user_id: "old|ana" }]);
  });

  it("leaves no session, no sign-in under way and no key of an old ID", () => {
    expect(before).toEqual([1, 1, 1]);
    expect(after).toEqual([0, 0, 0]);
  });

  it("finds an old ID that the new release refuses, before anything changes", () => {
    expect(refused).toEqual([{ subject: REFUSED }]);
    expect(refusedLater).toEqual([]);
  });

  it("finds an ID that an old release wrote after the conversion", async () => {
    const { run, runAsOwner } = database();
    const check = block("AS unknown");

    expect(await runAsOwner(check)).toEqual([]);

    await run(addMember("old|late"));

    const late = await runAsOwner(check);

    await run(removeMember("old|late"));
    expect(late).toEqual([{ user_id: "old|late" }]);
  });
};
