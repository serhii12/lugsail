import { Clock, Effect, Schema } from "effect";
import { Hono } from "hono";

import { Card, Title } from "../../client/ui/primitives.tsx";
import { publicArea } from "../app/areas.ts";
import { serve, serveJson } from "../app/door.ts";
import type { AppEnv } from "../app/env.ts";
import { pagesAt, showPage } from "../app/pages.ts";
import { action, implement, Refused } from "../business/action/action.ts";
import { Email, email, EmailAddress, mailSteps } from "../business/email/email.ts";
import { implementJob, job, JobWake, newJob } from "../business/jobs/jobs.ts";
import { JobStore } from "../business/jobs/store.ts";
import { newPublicId, PublicId } from "../foundation/ids.ts";

// A form, a slow job, a page with the result and a mail with the link, for the browser tests.
const Name = Schema.String.check(Schema.isMaxCodePoints(40));

const actions = {
  orderReport: action({
    name: "order_local_report",
    does: "Ask for a report and get its link by mail.",
    allowed: "anyone",
    input: Schema.Struct({ name: Name, email: EmailAddress }),
    output: Schema.Struct({ id: PublicId }),
    refuses: [],
  }),
  showReport: action({
    name: "show_local_report",
    does: "Show a report, or that it is still being made.",
    allowed: "anyone",
    input: Schema.Struct({ id: PublicId }),
    output: Schema.Struct({ title: Schema.String }),
    refuses: ["not-found"],
  }),
};

const reportReady = email({
  name: "report_ready",
  does: "Tell a reader that the report is there.",
  values: ["name"],
  subject: "home.title",
  paragraphs: ["home.signedInAs"],
  link: "landing.openApp",
});

const makeReport = job({
  name: "make_local_report",
  does: "Make a report, keep it and send its link.",
  input: Schema.Struct({ id: PublicId, name: Name, email: EmailAddress }),
  steps: {
    // Longer than a run after a request has, so it waits for the schedule.
    ask_ai: { output: Schema.String, timeoutMs: 120_000 },
    save: { output: Schema.Null, timeoutMs: 1_000 },
    ...mailSteps,
  },
});

// Null while a report is being made. One server runs in the local modes, so its memory will do.
const reports = new Map<PublicId, string | null>();

const { orderReport, showReport } = implement(actions, {
  orderReport: (_call, input) =>
    Effect.gen(function* () {
      const id = newPublicId();
      const start = { cause: id, now: yield* Clock.currentTimeMillis };

      reports.set(id, null);
      yield* JobStore.use((store) => store.add([newJob(makeReport, { id, ...input }, start)]));
      yield* JobWake.use((wake) => wake.soon);

      return { id };
    }),
  showReport: (_call, { id }) => {
    const report = reports.get(id);

    return report === undefined
      ? Effect.fail(new Refused("not-found"))
      : Effect.succeed({ title: report ?? "Being made" });
  },
});

// `wait-<seconds>` as the name makes the AI that slow.
const secondsOf = (name: string): number => Number(/^wait-(\d+)$/u.exec(name)?.[1] ?? 0);

export const localReport = implementJob(makeReport, {
  ask_ai: ({ input: { name } }) =>
    Effect.succeed(`Report for ${name}`).pipe(Effect.delay(`${secondsOf(name)} seconds`)),
  save: ({ input, made }) =>
    Effect.sync(() => {
      reports.set(input.id, made("ask_ai"));

      return null;
    }),
  write_mail: ({ input: { id, name, email: to } }) =>
    Email.use((mails) =>
      mails.write(reportReady, { to, values: { name }, path: `/__e2e/report?id=${id}` }),
    ),
  send_mail: ({ made, key }) =>
    Email.use((mails) => mails.send(made("write_mail"), key)).pipe(Effect.as(null)),
});

export const reportApi = new Hono<AppEnv>().route(
  "/public",
  publicArea(null).post(
    "/reports",
    serveJson(orderReport, { respond: (c, made) => c.json(made, 201) }),
  ),
);

export const reportPages = pagesAt("/__e2e/report").get(
  "/",
  serve(showReport, {
    query: { id: String },
    respond: (c, { title }) =>
      showPage(c, {
        name: "result",
        language: "en",
        draw: () => ({
          title,
          description: title,
          content: (
            <Card>
              <Title>{title}</Title>
            </Card>
          ),
        }),
      }),
  }),
);
