import { inspect } from "node:util";

import { Effect, Layer, Option, Schema, Tracer } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import en from "../../messages/en.json" with { type: "json" };
import { createJobRunner, noWake, readyJobs } from "../../src/server/app/jobs.ts";
import {
  Email,
  EmailAddress,
  type Mail,
  newMailJob,
} from "../../src/server/business/email/email.ts";
import { sendEmail } from "../../src/server/business/email/ready.ts";
import {
  type JobRows,
  memoryJobStore,
} from "../../src/server/business/jobs/internal/stores/memory.ts";
import { runDueJobs } from "../../src/server/business/jobs/jobs.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { createFakeResend } from "../../src/server/e2e/fake-resend.ts";
import { BUDGET, runOnce } from "../support/jobs.ts";
import { captureEvents } from "../support/logs.ts";
import { ANA, emailThrough, mailTo, reportReady, type Send } from "../support/mails.ts";
import { APP_ORIGIN, memoryServices } from "../support/server.ts";

const problem = (status: number, name: string, headers: Record<string, string> = {}) =>
  Response.json({ name }, { status, headers });

const write = (mail: Mail<typeof reportReady>) =>
  Effect.runPromise(
    Email.use((mails) => mails.write(reportReady, mail)).pipe(
      Effect.provide(emailThrough(() => Promise.reject(new Error("write sends nothing")))),
    ),
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a mail", () => {
  it("shows a value as text in the HTML, and keeps the subject on one line", async () => {
    const name = `<script>alert("1")</script>\nBcc: bob@reader.example`;
    const { to, subject, text, html } = await write(mailTo({ values: { name } }));

    expect({ to, subject }).toEqual({
      to: ANA,
      subject: 'Signed in as <script>alert("1")</script> Bcc: bob@reader.example',
    });
    expect(text).toContain(`Open the app: ${APP_ORIGIN}/r?id=secret-result`);
    expect(html).toContain(`<a href="${APP_ORIGIN}/r?id=secret-result">Open the app</a>`);
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });

  it.each(["//other.example/r", "https://other.example/", "javascript:alert(1)"])(
    "never links out of the app, to %s",
    async (path) => {
      await expect(write(mailTo({ path }))).rejects.toMatchObject({
        code: "mail-link-leaves-app",
        outcome: "give-up",
      });
    },
  );

  it.each(["a@b.example, c@d.example", "Ana <a@b.example>", "a@b.example\nBcc: c@d.example"])(
    "goes to one address, not to %s",
    (address) => {
      expect(Schema.is(EmailAddress)(address)).toBe(false);
    },
  );
});

describe("the addresses of a mail", () => {
  it.each([
    ["no reply address when the app has none", null, {}],
    ["the reply address of the app", "help@harbor.example", { reply_to: "help@harbor.example" }],
  ])("have the name of the product, and %s", async (_name, replyTo, expected) => {
    const bodies: string[] = [];
    const agents: Array<string | undefined> = [];

    const keep: Send = async (_url, init) => {
      agents.push(init.headers["user-agent"]);
      bodies.push(await new Response(init.body).text());

      return Response.json({ id: "1" });
    };

    await Effect.runPromise(
      Effect.gen(function* () {
        const mails = yield* Email;

        yield* mails.send(yield* mails.write(reportReady, mailTo()), "key");
      }).pipe(Effect.provide(emailThrough(keep, replyTo))),
    );

    const {
      subject: _subject,
      text: _text,
      html: _html,
      ...addresses
    } = JSON.parse(bodies[0] ?? "");

    expect(addresses).toEqual({
      from: `${en.app.name} <hello@mail.harbor.example>`,
      to: [ANA],
      ...expected,
    });
    // Not every host sends a name of its own, and Resend refuses a request without one.
    expect(agents).toEqual([`${encodeURIComponent(en.app.name)}/1.0`]);
  });
});

const at22 = Date.UTC(2026, 11, 26, 22);
const MINUTE = 60_000;

describe("Resend", () => {
  it.each<[string, () => Promise<Response>, object]>([
    [
      "is busy",
      async () => problem(429, "rate_limit_exceeded", { "retry-after": "90" }),
      { outcome: "retry", afterMs: 90_000 },
    ],
    [
      "has a used up daily quota",
      async () => problem(429, "daily_quota_exceeded"),
      { outcome: "retry", afterMs: 120 * MINUTE },
    ],
    [
      "is down, with no JSON",
      async () => new Response("<html>", { status: 502 }),
      { outcome: "retry", code: "mail-502" },
    ],
    [
      "still works on the same key",
      async () => problem(409, "concurrent_idempotent_requests"),
      { outcome: "retry" },
    ],
    [
      "cannot be reached",
      () => Promise.reject(new TypeError("no route")),
      { outcome: "retry", code: "mail-unreachable" },
    ],
    [
      "got the key with another mail",
      async () => problem(409, "invalid_idempotent_request"),
      { outcome: "give-up" },
    ],
    [
      "refuses the key of the app",
      async () => problem(401, "validation_error"),
      { outcome: "retry", code: "mail-401-validation-error" },
    ],
    [
      "does not know the domain of the sender",
      async () => problem(403, "validation_error"),
      { outcome: "retry", code: "mail-403-validation-error" },
    ],
    [
      "blocks the request before it reads the key",
      async () => new Response("error code: 1010", { status: 403 }),
      { outcome: "retry", code: "mail-403" },
    ],
    [
      "says yes with no ID of a mail",
      async () => Response.json({}),
      { outcome: "retry", code: "mail-200" },
    ],
    [
      "says yes with no JSON",
      async () => new Response("OK"),
      { outcome: "retry", code: "mail-200" },
    ],
    [
      "says yes with an ID that is no text",
      async () => Response.json({ id: 7 }),
      { outcome: "retry", code: "mail-200" },
    ],
    ["refuses the mail", async () => problem(422, "validation_error"), { outcome: "give-up" }],
  ])("%s", async (_name, answer, expected) => {
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(at22);

        const mails = yield* Email;
        const mail = yield* mails.write(reportReady, mailTo());

        return yield* Effect.flip(mails.send(mail, "key"));
      }).pipe(Effect.provide(Layer.merge(emailThrough(answer), TestClock.layer()))),
    );

    expect(failure).toMatchObject(expected);
  });
});

describe("a mail job", () => {
  it("sends one mail, also when Resend is down and when its answer gets lost", async () => {
    const resend = createFakeResend();
    const sent: string[] = [];

    const send: Send = async (url, init) => {
      sent.push(`${init.headers["idempotency-key"]} ${await new Response(init.body).text()}`);

      if (sent.length === 1) {
        return problem(500, "internal_server_error");
      }

      const response = await resend.send(url, init);

      return sent.length === 2 ? Promise.reject(new TypeError("The connection broke")) : response;
    };

    const status = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* JobStore;
        const added = newMailJob(reportReady, mailTo(), { cause: "order-1", now: 0 });
        const again = newMailJob(reportReady, mailTo(), { cause: "order-1", now: 0 });

        yield* store.add([added, again]);

        for (let turn = 0; turn < 5; turn += 1) {
          yield* runDueJobs([sendEmail], BUDGET);
          yield* TestClock.adjust(2 * MINUTE);
        }

        return Option.getOrThrow(yield* store.find(added.id)).status;
      }).pipe(
        Effect.provide(
          Layer.mergeAll(memoryJobStore(), emailThrough(send), noWake, TestClock.layer()),
        ),
      ),
    );

    expect(status).toBe("done");
    expect(sent).toHaveLength(3);
    expect(new Set(sent).size).toBe(1);
    expect(resend.mails.map(({ mail }) => mail)).toEqual([
      expect.objectContaining({ to: [ANA], subject: "Signed in as Ana" }),
    ]);
  });

  it("goes to the reader of its own order, under a key of its own", async () => {
    const resend = createFakeResend();
    const readers = [ANA, EmailAddress.make("bob@reader.example")];

    await Effect.runPromise(
      Effect.gen(function* () {
        const jobs = readers.map((to, order) =>
          newMailJob(reportReady, mailTo({ to }), { cause: `order-${order}`, now: 0 }),
        );

        yield* JobStore.use((store) => store.add(jobs));
        yield* runDueJobs([sendEmail], BUDGET);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(memoryJobStore(), emailThrough(resend.send), noWake, TestClock.layer()),
        ),
      ),
    );

    expect(resend.mails.map(({ mail }) => mail.to[0]).toSorted()).toEqual(readers);
    expect(new Set(resend.mails.map(({ key }) => key)).size).toBe(2);
  });

  it("that fails for good says so in the log, with nothing of the mail in a log or a span", async () => {
    const events = captureEvents();
    const rows: JobRows = new Map();
    const store = memoryJobStore(rows);
    const spans: Tracer.NativeSpan[] = [];

    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);

        spans.push(span);

        return span;
      },
    });

    const added = newMailJob(reportReady, mailTo(), { cause: "order-1", now: 0 });

    await Effect.runPromise(
      Effect.provide(
        JobStore.use((jobs) => jobs.add([added])),
        store,
      ),
    );

    const run = createJobRunner(
      {
        services: () => Layer.merge(memoryServices()(), store),
        email: () => emailThrough(async () => problem(422, "validation_error")),
        payments: null,
        tracing: { tracer, traceId: () => undefined },
      },
      readyJobs,
    );

    await runOnce(run);

    expect(events.text()).toContain('"job_name":"send_email","job_step":"send_mail"');
    expect(events.text()).toContain('"job_failed":true,"job_code":"mail-422-validation-error"');
    expect(spans.map(({ name }) => name)).toContain("resend.emails.send");

    const seen = `${events.text()} ${inspect(
      spans.map(({ name, attributes, status }) => ({ name, attributes, status })),
      { depth: 20, maxStringLength: null, maxArrayLength: null },
    )}`;

    expect(
      [ANA, "Signed in", "secret-result", "re_marked", added.id].filter((text) =>
        seen.includes(text),
      ),
    ).toEqual([]);
  });
});
