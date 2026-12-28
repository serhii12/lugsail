import { inspect } from "node:util";

import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { type OnDatabase, operate } from "../../hosting/operator.ts";
import { createApp } from "../../src/server/app/app.ts";
import type { ServicesFactory } from "../../src/server/app/services.ts";
import { redirectOf } from "../support/http.ts";
import { requestsTo } from "../support/requests.ts";
import { testApp } from "../support/server.ts";

interface OperatedDatabase {
  readonly services: ServicesFactory;
  readonly onDatabase: OnDatabase;
  readonly run: (statement: string) => Promise<ReadonlyArray<object>>;
  // How this database writes the time of now.
  readonly now: string;
}

const decodeCount = Schema.decodeUnknownSync(
  Schema.Tuple([Schema.Struct({ n: Schema.NumberFromString })]),
);

const TOKENS_STAY = "Access tokens of agents still work until they expire.";

// The command as a person runs it, on every real database.
export const signOutEveryoneContract = (database: () => OperatedDatabase) => {
  // The command never shows an error of the database, so a failed test could not say why. `errors` can.
  const signOut = async () => {
    const { onDatabase } = database();
    const errors: string[] = [];

    const noting: OnDatabase = onDatabase.ok
      ? {
          ok: true,
          run: async (program) => {
            try {
              return await onDatabase.run(program);
            } catch (error) {
              errors.push(inspect(error, { depth: 6 }));
              throw error;
            }
          },
        }
      : onDatabase;

    const ended = await operate({ args: ["sign-out-everyone"], ask: async () => "yes" }, noting);

    return { ...ended, errors };
  };

  const count = async (what: string) =>
    decodeCount(await database().run(`SELECT CAST(${what} AS TEXT) AS n`))[0].n;

  const addSessions = (many: number) =>
    database()
      .run(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${many})
        INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at)
        SELECT 'many-' || i, 'user-' || i, ${database().now}, ${database().now} FROM n`);

  const clear = async () => {
    await database().run("DELETE FROM sessions");
    await database().run("DELETE FROM login_attempts");
  };

  const left = async () => ({
    sessions: await count("(SELECT count(*) FROM sessions)"),
    attempts: await count("(SELECT count(*) FROM login_attempts)"),
  });

  describe("sign-out-everyone", () => {
    beforeEach(clear);

    afterEach(clear);

    it("ends each session and each sign-in under way, and no access token", async () => {
      const { dependencies, idp } = testApp();
      const app = createApp({ ...dependencies, services: database().services });
      const { send, signedIn } = requestsTo(app, idp);
      const [ana, raj] = [await signedIn("ana", "session"), await signedIn("raj", "session")];
      const agent = await signedIn("ana", "token");

      const statuses = () =>
        Promise.all(
          [ana, raj, agent].map(async (headers) => (await send("/api/v1/me", { headers })).status),
        );

      expect(await statuses()).toEqual([200, 200, 200]);

      const login = await send("/auth/login");

      const cookie = login.headers
        .getSetCookie()
        .map((each) => each.split(";")[0])
        .join("; ");

      const back = idp.approve(await redirectOf(login), "ana");
      // The helper starts each sign-in twice, so more than this one are open.
      const { attempts } = await left();
      const { exitCode, stdout, stderr, errors } = await signOut();

      expect({ exitCode, stdout, errors }).toEqual({
        errors: [],
        exitCode: 0,
        stdout: `{"sessions":2,"signIns":${attempts},"accessTokens":"valid-until-they-expire"}\n`,
      });
      expect(stderr).toContain(TOKENS_STAY);
      expect(await statuses()).toEqual([401, 401, 200]);

      const late = await send(`${back.pathname}${back.search}`, { headers: { cookie } });

      expect(late.headers.get("location")).toBe("/signin?error=expired");
      expect(await left()).toEqual({ sessions: 0, attempts: 0 });

      // Nothing stays behind that keeps people out.
      const again = await signedIn("ana", "session");

      expect((await send("/api/v1/me", { headers: again })).status).toBe(200);
    });

    it("ends more sessions than one step takes", async () => {
      await addSessions(1_003);

      expect(await signOut()).toMatchObject({
        errors: [],
        exitCode: 0,
        stdout: expect.stringContaining('"sessions":1003'),
      });
      expect(await left()).toEqual({ sessions: 0, attempts: 0 });
    }, 30_000);

    it("does not call it a failure when there is nothing to end", async () => {
      expect(await signOut()).toMatchObject({
        errors: [],
        exitCode: 0,
        stdout: expect.stringContaining('"sessions":0,"signIns":0'),
      });
    });
  });
};
