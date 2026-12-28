import { createHash } from "node:crypto";
import { inspect } from "node:util";

import { Exit, Option, Tracer } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import type { ServicesFactory } from "../../src/server/app/services.ts";
import { SESSION } from "../support/cookies.ts";
import { PROVIDER } from "../support/idp.ts";
import { captureEvents } from "../support/logs.ts";
import { requestsTo } from "../support/requests.ts";
import { signToken, testApp, testEnv } from "../support/server.ts";
import { tracedApp } from "../support/traced-app.ts";

export const recordSpans = () => {
  const spans: Tracer.NativeSpan[] = [];

  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);

      spans.push(span);

      return span;
    },
  });

  return { spans, tracing: { tracer, traceId: () => undefined } };
};

const hasFailed = ({ status }: Tracer.NativeSpan): boolean =>
  "exit" in status && Exit.isFailure(status.exit);

const start = (services: ServicesFactory) => {
  const { spans, tracing } = recordSpans();

  const app = tracedApp({
    services,
    tracing,
    callOut: () => Promise.resolve(),
  });

  const ask = (text: string, key: string) =>
    app.request(
      "/api/public/ask",
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({ text }),
      },
      testEnv(),
    );

  return { spans, ask };
};

const startSignedIn = async (services: ServicesFactory) => {
  const { spans, tracing } = recordSpans();
  const { dependencies, idp } = testApp();
  const events = captureEvents();
  const { send, signIn } = requestsTo(createApp({ ...dependencies, services, tracing }), idp);
  const subject = `person|${crypto.randomUUID()}`;
  const { jar } = await signIn(subject);

  // What one more request asks of the identities.
  const lookupsOf = async (headers: Readonly<Record<string, string>>) => {
    const before = spans.length;
    const { status } = await send("/api/v1/me", { headers });

    const names = spans.slice(before).flatMap(({ name }) => /identities\.\w+$/u.exec(name) ?? []);

    return status === 200 ? names : [`status ${status}`];
  };

  const listTenants = async (headers: Readonly<Record<string, string>>) =>
    (await send("/api/v1/tenants", { headers })).status;

  return { spans, subject, events, jar, lookupsOf, listTenants };
};

export interface TracedDatabase {
  readonly services: ServicesFactory;
  // Makes every new claim of a key fail, with the key in the error.
  readonly refuseClaims: () => Promise<void>;
}

// `database` is read late, because a real database is opened in beforeAll.
export const tracingContract = (database: () => TracedDatabase) => {
  describe("the spans of a sign-in", () => {
    it("have one read for a token of a known user, and none for a session", async () => {
      const { subject, jar, lookupsOf } = await startSignedIn(database().services);

      expect(await lookupsOf({ authorization: `Bearer ${await signToken(subject)}` })).toEqual([
        "identities.find",
      ]);
      expect(await lookupsOf({ cookie: jar.header() })).toEqual([]);
    });

    it("say who acts, a person or software, when an action runs", async () => {
      const { spans, subject, jar, listTenants } = await startSignedIn(database().services);

      expect(await listTenants({ cookie: jar.header() })).toBe(200);
      expect(await listTenants({ authorization: `Bearer ${await signToken(subject)}` })).toBe(200);
      expect(
        spans.flatMap(({ name, attributes }) =>
          name === "list_tenants" ? [attributes.get("action.by")] : [],
        ),
      ).toEqual(["person", "software"]);
    });

    it("say nothing of the person, the software or the provider, and neither does the log", async () => {
      const { spans, subject, events, jar, lookupsOf, listTenants } = await startSignedIn(
        database().services,
      );

      const client = `https://agents.example/${crypto.randomUUID()}`;
      const claims = { email: `${crypto.randomUUID()}@mail.example`, client_id: client };
      const good = await signToken(subject, { claims });
      const refused = await signToken(subject, { claims, audience: "other-api" });

      expect(await lookupsOf({ authorization: `Bearer ${good}` })).toEqual(["identities.find"]);
      expect(events.last()["auth_provider"]).toBe(
        createHash("sha256").update(PROVIDER.issuer).digest("hex").slice(0, 8),
      );
      expect(events.last()["agent_client"]).toBe(
        createHash("sha256").update(client).digest("hex").slice(0, 32),
      );
      expect(await listTenants({ authorization: `Bearer ${good}` })).toBe(200);
      expect(await lookupsOf({ authorization: `Bearer ${refused}` })).toEqual(["status 401"]);
      expect(events.last()["auth_error"]).toBe("ERR_JWT_CLAIM_VALIDATION_FAILED");
      expect(await lookupsOf({ cookie: jar.header() })).toEqual([]);
      expect(events.last()).not.toHaveProperty("agent_client");
      expect(spans.map(({ name }) => name)).toContain("auth.userOf");

      const seen = `${events.text()} ${inspect(
        spans.map(({ name, attributes, status }) => ({ name, attributes, status })),
        { depth: 20, maxStringLength: null, maxArrayLength: null },
      )}`;

      const [, session = ""] = new RegExp(`${SESSION}=([^;]+)`, "u").exec(jar.header()) ?? [];
      const { host } = new URL(PROVIDER.issuer);

      // Each part of a token too, because its claims are only encoded.
      const secrets = [good, refused, ...good.split("."), ...refused.split(".")];

      expect(session).toHaveLength(43);
      expect(
        [subject, host, client, claims.email, session, ...secrets].filter((text) =>
          seen.includes(text),
        ),
      ).toEqual([]);
    });
  });

  describe("the spans of a request", () => {
    it("name the action, its door and its outcome, over the steps in the database", async () => {
      const { spans, ask } = start(database().services);

      await ask("hello", crypto.randomUUID());
      await ask("refuse", crypto.randomUUID());
      await ask("crash", crypto.randomUUID());

      const runs = spans.filter(({ name }) => name === "ask_around");
      const door = { "action.name": "ask_around", "action.door": "http" };

      expect(runs.map((run) => [Object.fromEntries(run.attributes), hasFailed(run)])).toEqual([
        [{ ...door, "action.outcome": "ok" }, false],
        [{ ...door, "action.outcome": "not-today" }, false],
        [{ ...door, "error.type": "TypeError" }, true],
      ]);

      const claims = spans.filter(({ name }) => name.endsWith("idempotency_keys.claim"));

      expect(claims.map(({ parent }) => Option.getOrNull(parent))).toEqual(runs);
    });

    it("carry nothing that a caller sent, also when a statement fails", async () => {
      const { spans, ask } = start(database().services);
      const mark = crypto.randomUUID();
      const key = crypto.randomUUID();

      const answers = [
        await ask(`hello ana@example.com ${mark}`, key),
        await ask(`crash ana@example.com ${mark}`, crypto.randomUUID()),
      ];

      await database().refuseClaims();

      const refusedKey = crypto.randomUUID();

      answers.push(await ask(`hello ${mark}`, refusedKey));

      expect(answers.map(({ status }) => status)).toEqual([200, 500, 500]);

      const claim = spans.findLast(({ name }) => name.endsWith("idempotency_keys.claim"));

      expect(claim?.attributes.get("error.type")).toEqual(expect.any(String));

      const seen = inspect(
        spans.map(({ name, attributes, status, events }) => ({ name, attributes, status, events })),
        { depth: 20, maxStringLength: null, maxArrayLength: null },
      );

      expect(
        [mark, key, refusedKey, "ana@example.com"].filter((sent) => seen.includes(sent)),
      ).toEqual([]);
    });
  });
};
