// The code samples of the guides, as real code: the types and the start-up check them here, and the
// test holds that the guides show the same lines. Change both together.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Effect, Schema } from "effect";
import { expect, it } from "vite-plus/test";

import { action } from "../../src/server/business/action/action.ts";
import { email, Email, EmailAddress, mailSteps } from "../../src/server/business/email/email.ts";
import { implementJob, job } from "../../src/server/business/jobs/jobs.ts";
import { PaidOrder, Sold } from "../../src/server/business/payments/payments.ts";
import { PublicId } from "../../src/server/foundation/ids.ts";

const Numbers = Schema.Array(Schema.Int);
const Answers = Schema.Array(Schema.Int).check(Schema.isMaxLength(10));

const reportReady = email({
  name: "sample_ready",
  does: "Tell a reader that the report is there.",
  values: [],
  subject: "home.title",
  paragraphs: ["home.title"],
  link: "landing.openApp",
});

const workOut = () => Effect.succeed([1]);

const askAi = (
  _numbers: typeof Numbers.Type,
  _call: { readonly key: string; readonly signal: AbortSignal },
) => Effect.succeed("A report");

const saveReport = (_id: PublicId, _text: string) => Effect.void;

export const jobs = {
  makeReport: job({
    name: "make_report",
    does: "Make the report, keep it and send its link.",
    input: Schema.Struct({ reportId: PublicId, email: EmailAddress }),
    steps: {
      work_out: { output: Numbers, timeoutMs: 5_000 },
      ask_ai: { output: Schema.String, timeoutMs: 180_000 },
      save: { output: Schema.Null, timeoutMs: 5_000 },
      ...mailSteps,
    },
  }),
};

export const makeReport = implementJob(jobs.makeReport, {
  work_out: workOut,
  ask_ai: ({ made, key, signal }) => askAi(made("work_out"), { key, signal }),
  save: ({ input, made }) => saveReport(input.reportId, made("ask_ai")).pipe(Effect.as(null)),
  write_mail: ({ input }) =>
    Email.use((mails) =>
      mails.write(reportReady, {
        to: input.email,
        values: {},
        path: `/r?id=${input.reportId}`,
      }),
    ),
  send_mail: ({ made, key }) =>
    Email.use((mails) => mails.send(made("write_mail"), key)).pipe(Effect.as(null)),
});

const sendReport = job({
  name: "send_report",
  does: "Send the link of a report that was paid for.",
  input: PaidOrder,
  steps: mailSteps,
});

export const actions = {
  buyReport: action({
    name: "buy_report",
    does: "Buy the full report of a quiz.",
    allowed: "anyone",
    once: true,
    costs: true,
    input: Schema.Struct({ answers: Answers }),
    output: Sold,
    refuses: [],
    price: {
      amount: 900,
      currency: "usd",
      title: "Full report",
      page: (id) => `/r?id=${id}`,
      backTo: "/quiz",
      makes: sendReport,
    },
  }),
};

const DOCS = join(import.meta.dirname, "../../../../docs");

// Without the spaces at the start, because a guide may show a part from deeper inside.
const linesOf = (text: string): string => text.replaceAll(/^\s+/gmu, "").trim();

it("shows only code in the guides that compiles", () => {
  const compiled = linesOf(readFileSync(import.meta.filename, "utf8"));

  const samples = readdirSync(DOCS, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md"))
    .flatMap((path) =>
      [...readFileSync(join(DOCS, path), "utf8").matchAll(/^```tsx?\n([^]*?)^```$/gmu)].map(
        ([, sample = ""]) => ({ path, sample: linesOf(sample) }),
      ),
    );

  expect(samples.length).toBeGreaterThan(0);
  expect(samples.filter(({ sample }) => !compiled.includes(sample))).toEqual([]);
});
