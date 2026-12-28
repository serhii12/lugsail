import { describe, expect, it } from "vite-plus/test";

import type { SignInProvider } from "../../settings.ts";
import { createApp } from "../../src/server/app/app.ts";
import type { ServicesFactory } from "../../src/server/app/services.ts";
import { SESSION } from "../support/cookies.ts";
import { accountsSql } from "../support/doc-sql.ts";
import { jsonOf } from "../support/http.ts";
import { fakeIssuer, PROVIDER } from "../support/idp.ts";
import { captureEvents } from "../support/logs.ts";
import { requestsTo } from "../support/requests.ts";
import { testApp } from "../support/server.ts";

const old = await fakeIssuer(PROVIDER);

const next = await fakeIssuer({
  issuer: "https://quay.test/",
  jwksUrl: "https://quay.test/jwks",
  audience: "quay-api",
  clientId: "quay-web",
  idTokenAlgorithm: "EdDSA",
  registration: "linked",
  scopes: { read: "read", write: "write" },
});

const as = (provider: SignInProvider, registration: SignInProvider["registration"]) => ({
  ...provider,
  registration,
});

export interface OwnedDatabase {
  readonly services: ServicesFactory;
  // As the role that owns the tables.
  readonly runAsOwner: (statement: string) => Promise<ReadonlyArray<object>>;
}

// The same app and rows all the way. Only the list of providers changes, as with each deploy.
const openSwitch = ({ services }: OwnedDatabase) => {
  const { dependencies, idps } = testApp(undefined, undefined, [old, next]);
  const app = createApp({ ...dependencies, services });

  return (...providers: ReadonlyArray<SignInProvider>) => {
    const env = { AUTH_PROVIDERS: JSON.stringify(providers) };

    const at = (issuer: typeof old) => {
      const idp = idps.get(issuer.provider.issuer);

      if (idp === undefined) {
        throw new Error("This issuer is not open");
      }

      const { send, signIn } = requestsTo(app, idp, env, issuer.signToken);

      const byToken = async (subject: string) => {
        const token = await issuer.signToken(subject, { claims: { email: "ana@mail.example" } });
        const headers = { authorization: `Bearer ${token}` };
        const answer = await send("/api/v1/me", { headers });

        return answer.ok ? (await jsonOf<{ userId: string }>(answer)).userId : answer.status;
      };

      return { send, signIn, byToken };
    };

    return { old: at(old), next: at(next) };
  };
};

type Pair = readonly [userId: string, subject: string];

// As docs/accounts.md says to write an ID with an apostrophe.
const quoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;

const ISSUERS = { "<issuer of A>": old.provider.issuer, "<issuer of B>": next.provider.issuer };

const withPairs = (mark: string, pairs: ReadonlyArray<Pair>) =>
  accountsSql(["WITH pairs", mark], {
    "('<user-id>', '<ID at B>')": pairs
      .map((pair) => `(${pair.map(quoted).join(", ")})`)
      .join(", "),
    "<who checked it>": "checked by two people",
    ...ISSUERS,
  });

const link = (...pairs: ReadonlyArray<Pair>) => withPairs("INSERT INTO", pairs);
const wrongPairs = (...pairs: ReadonlyArray<Pair>) => withPairs("AS wrong", pairs);
const missingPeople = () => accountsSql(["AS missing"], ISSUERS);

// An ID at a provider can hold an apostrophe.
const newPerson = () => {
  const run = crypto.randomUUID();

  return { atOld: `old|o'hara|${run}`, atNext: `next|o'hara|${run}` };
};

// `database` is read late, because a real one is opened in beforeAll.
export const providerSwitchContract = (database: () => OwnedDatabase) => {
  // Other tests leave rows in the same tables, so each one looks at its own only.
  const listed = async (
    statement: string,
    column: "subject" | "user_id",
    mine: Iterable<string>,
  ) => {
    const text = JSON.stringify(
      (await database().runAsOwner(statement)).map((row) => Object.entries(row)),
    );

    return [...mine].filter((one) => text.includes(JSON.stringify([column, one])));
  };

  // The users of these pairs that the check of the guide lists.
  const wrongOf = async (...pairs: ReadonlyArray<Pair>) =>
    listed(wrongPairs(...pairs), "user_id", new Set(pairs.map(([userId]) => userId)));

  const tiesOf = (...subjects: ReadonlyArray<string>) =>
    database().runAsOwner(
      `SELECT subject FROM identities WHERE subject IN (${subjects.map(quoted).join(", ")})`,
    );

  describe("a change of the sign-in provider", () => {
    it("gives no user to someone who is not tied, by any way in, also with an equal email", async () => {
      const { atOld, atNext } = newPerson();
      const deploy = openSwitch(database());
      const events = captureEvents();
      const first = deploy(as(old.provider, "open"), next.provider);

      expect(await first.old.byToken(atOld)).toEqual(expect.any(String));
      expect(await first.next.byToken(atNext)).toBe(401);
      expect(events.last()).toMatchObject({ auth_error: "not-linked" });

      const flipped = deploy(next.provider, as(old.provider, "linked"));
      const { answer, jar } = await flipped.next.signIn(atNext);

      expect(answer.headers.get("location")).toBe("/signin?error=failed");
      expect(jar.has(SESSION)).toBe(false);

      await flipped.next.send("/api/public/orders?id=none", {
        headers: { authorization: `Bearer ${await next.signToken(atNext)}` },
      });

      expect(events.last()).toMatchObject({ auth_error: "not-linked" });
      expect(events.last()).not.toHaveProperty("user_id");
      expect(await tiesOf(atNext)).toEqual([]);
    });

    it("keeps each person, their tenants and their open sessions, step by step", async () => {
      const { atOld, atNext } = newPerson();
      const deploy = openSwitch(database());
      const start = deploy(as(old.provider, "open"));
      const { jar } = await start.old.signIn(atOld);
      const session = { cookie: jar.header() };
      const userId = String(await start.old.byToken(atOld));

      const tenantsBy = async (
        { send }: Pick<typeof start.old, "send">,
        headers: Readonly<Record<string, string>>,
      ) => jsonOf(await send("/api/v1/tenants", { headers }));

      const tenants = await tenantsBy(start.old, session);

      expect(tenants).toMatchObject({ tenants: [{ personalOf: userId, role: "owner" }] });

      const both = deploy(as(old.provider, "open"), next.provider);

      expect(await both.next.byToken(atNext)).toBe(401);
      expect(await listed(missingPeople(), "user_id", [userId])).toEqual([userId]);
      expect(await database().runAsOwner(wrongPairs([userId, atNext]))).toEqual([]);
      await database().runAsOwner(link([userId, atNext]));
      expect(await listed(missingPeople(), "user_id", [userId])).toEqual([]);
      expect(await both.next.byToken(atNext)).toBe(userId);

      // Both linked: the browser is at the new one, and nobody new gets in anywhere.
      const flipped = deploy(next.provider, as(old.provider, "linked"));
      const again = await flipped.next.signIn(atNext);

      expect(again.answer.headers.get("location")).toBe("/");
      expect(await tenantsBy(flipped.next, { cookie: again.jar.header() })).toEqual(tenants);
      expect(await tenantsBy(flipped.next, session)).toEqual(tenants);
      expect(await flipped.old.byToken(atOld)).toBe(userId);
      expect(await flipped.old.byToken(newPerson().atOld)).toBe(401);
      expect(await flipped.next.byToken(newPerson().atNext)).toBe(401);

      const opened = deploy(as(next.provider, "open"), as(old.provider, "linked"));
      const third = await opened.next.signIn(atNext);

      expect(third.answer.headers.get("location")).toBe("/");
      expect(await tenantsBy(opened.next, { cookie: third.jar.header() })).toEqual(tenants);
      expect(await opened.old.byToken(atOld)).toBe(userId);
      expect(await opened.old.byToken(newPerson().atOld)).toBe(401);

      const done = deploy(as(next.provider, "open"));

      expect(await done.old.byToken(atOld)).toBe(401);
      expect(await done.next.byToken(atNext)).toBe(userId);
      expect(await tenantsBy(done.next, session)).toEqual(tenants);
      expect(await done.next.byToken(newPerson().atNext)).toEqual(expect.any(String));
    });

    it("ties all of the pairs or none, and says which one is wrong before", async () => {
      const [taken, fresh] = [newPerson(), newPerson()];
      const { old: atOldOnly } = openSwitch(database())(as(old.provider, "open"));
      const takenId = String(await atOldOnly.byToken(taken.atOld));
      const freshId = String(await atOldOnly.byToken(fresh.atOld));

      await database().runAsOwner(link([takenId, taken.atNext]));

      const pairs = [
        [freshId, fresh.atNext],
        [takenId, taken.atNext],
      ] as const;

      expect(await database().runAsOwner(wrongPairs(...pairs))).toEqual([
        { user_id: takenId, subject: taken.atNext },
      ]);
      await expect(database().runAsOwner(link(...pairs))).rejects.toThrow(/unique/iu);
      expect(await tiesOf(fresh.atNext, taken.atNext)).toEqual([{ subject: taken.atNext }]);
    });

    it("finds each wrong pair before anything is tied", async () => {
      const [one, two] = [newPerson(), newPerson()];
      const { old: atOldOnly } = openSwitch(database())(as(old.provider, "open"));
      const oneId = String(await atOldOnly.byToken(one.atOld));
      const twoId = String(await atOldOnly.byToken(two.atOld));
      const nobody = crypto.randomUUID();

      expect(await wrongOf([oneId, one.atNext], [twoId, two.atNext])).toEqual([]);
      expect(await wrongOf([oneId, one.atNext], [nobody, two.atNext])).toEqual([nobody]);
      expect(await wrongOf([oneId, one.atNext], [oneId, two.atNext])).toEqual([oneId]);
      expect(await wrongOf([oneId, one.atNext], [twoId, one.atNext])).toEqual([oneId, twoId]);
    });

    it("finds a tie to a user who does not exist", async () => {
      const { atOld, atNext } = newPerson();
      const check = accountsSql(["AS tie"], {});
      const { old: before } = openSwitch(database())(as(old.provider, "open"));
      const userId = String(await before.byToken(atOld));

      const nobody = crypto.randomUUID();
      const lost = newPerson().atNext;

      await database().runAsOwner(link([userId, atNext]));
      expect(await listed(check, "subject", [atNext, lost])).toEqual([]);

      await database().runAsOwner(link([nobody, lost]));
      expect(await listed(check, "subject", [atNext, lost])).toEqual([lost]);
      expect(await listed(check, "user_id", [userId, nobody])).toEqual([nobody]);
    });
  });
};
