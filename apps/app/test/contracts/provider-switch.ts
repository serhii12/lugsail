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

const link = (userId: string, subject: string) =>
  accountsSql(["WITH pairs"], {
    "<user-id>": userId,
    "<ID at B>": subject,
    "<issuer of B>": next.provider.issuer,
    "<who checked it>": "checked by two people",
  });

const newPerson = () => {
  const run = crypto.randomUUID();

  return { atOld: `old|${run}`, atNext: `next|${run}` };
};

// `database` is read late, because a real one is opened in beforeAll.
export const providerSwitchContract = (database: () => OwnedDatabase) =>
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
      expect(
        await database().runAsOwner(`SELECT 1 AS n FROM identities WHERE subject = '${atNext}'`),
      ).toEqual([]);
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

      expect(tenants).toMatchObject({ tenants: [{ personal: true, role: "owner" }] });

      const both = deploy(as(old.provider, "open"), next.provider);

      expect(await both.next.byToken(atNext)).toBe(401);
      await database().runAsOwner(link(userId, atNext));
      expect(await both.next.byToken(atNext)).toBe(userId);
      // Nothing of the statement stays when one line is wrong.
      await expect(database().runAsOwner(link(userId, atNext))).rejects.toThrow(/unique/iu);

      const flipped = deploy(as(next.provider, "open"), as(old.provider, "linked"));
      const again = await flipped.next.signIn(atNext);

      expect(again.answer.headers.get("location")).toBe("/");
      expect(await tenantsBy(flipped.next, { cookie: again.jar.header() })).toEqual(tenants);
      expect(await flipped.old.byToken(atOld)).toBe(userId);
      expect(await flipped.old.byToken(newPerson().atOld)).toBe(401);

      const done = deploy(as(next.provider, "open"));

      expect(await done.old.byToken(atOld)).toBe(401);
      expect(await done.next.byToken(atNext)).toBe(userId);
      expect(await tenantsBy(done.next, session)).toEqual(tenants);
      expect(await done.next.byToken(newPerson().atNext)).toEqual(expect.any(String));
    });

    it("finds a tie to a user who does not exist", async () => {
      const { atOld, atNext } = newPerson();
      const check = accountsSql(["AS tie"], {});
      const { old: before } = openSwitch(database())(as(old.provider, "open"));
      const userId = String(await before.byToken(atOld));

      await database().runAsOwner(link(userId, atNext));
      expect(await database().runAsOwner(check)).toEqual([]);

      const nobody = crypto.randomUUID();
      const lost = newPerson().atNext;

      await database().runAsOwner(link(nobody, lost));
      expect(await database().runAsOwner(check)).toEqual([{ subject: lost, user_id: nobody }]);
    });
  });
