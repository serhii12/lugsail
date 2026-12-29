// Email: writes one mail once, in English, and sends the same bytes on every try.

import { Context, type Effect, Layer, Schema } from "effect";

import type { MessageKey } from "../../../language/language.ts";
import { job, newJob, type NewJob, type StepFailed } from "../jobs/jobs.ts";
import { declareEmail, type OnlyKnown } from "./internal/declare.ts";
import { type EmailSettings, emailFrom } from "./internal/service.ts";

// No name and no list.
export const EmailAddress = Schema.String.check(
  Schema.isMaxCodePoints(254),
  Schema.isPattern(/^[^\s@,;:<>"()[\]\\]+@[^\s@,;:<>"()[\]\\]+\.[^\s@,;:<>"()[\]\\]+$/u),
).pipe(Schema.brand("EmailAddress"));

export type EmailAddress = typeof EmailAddress.Type;

export interface EmailKind {
  readonly name: string;
  readonly does: string;
  // The names between { and } in the texts. Write numbers, money and dates as text first.
  readonly values: ReadonlyArray<string>;
  // Keys of messages/en.json.
  readonly subject: MessageKey;
  readonly paragraphs: ReadonlyArray<MessageKey>;
  readonly link?: MessageKey;
}

// Adds the mail to the list that docs/system.md is made from.
export const email = <const K extends EmailKind>(declared: K & OnlyKnown<K>): K =>
  declareEmail(declared);

export { declaredEmails } from "./internal/declare.ts";

export type Mail<K extends EmailKind = EmailKind> = {
  readonly to: EmailAddress;
  readonly values: Readonly<Record<K["values"][number], string>>;
} & (K extends { readonly link: MessageKey }
  ? { readonly path: string; readonly morePaths?: ReadonlyArray<string> }
  : {
      readonly path?: EmailKind extends K ? string | undefined : never;
      readonly morePaths?: never;
    });

// The output of a step, so a retry sends the same bytes.
export const Written = Schema.Struct({
  from: Schema.String,
  replyTo: Schema.NullOr(Schema.String),
  to: Schema.String,
  subject: Schema.String,
  text: Schema.String,
  html: Schema.String,
});

export type Written = typeof Written.Type;

export interface EmailContract {
  // Sends nothing.
  readonly write: <K extends EmailKind>(
    kind: K,
    mail: Mail<K>,
  ) => Effect.Effect<Written, StepFailed>;
  // The same key sends once in 24 hours. For a job step only.
  readonly send: (mail: Written, key: string) => Effect.Effect<void, StepFailed>;
}

export class Email extends Context.Service<Email, EmailContract>()("Email") {}

// With null, a mail waits for a release that sends mail, and fails after 23 hours.
export const emailLayer = (settings: EmailSettings | null): Layer.Layer<Email> =>
  Layer.succeed(Email)(emailFrom(settings));

// Spread them into the steps of a job.
export const mailSteps = {
  write_mail: { output: Written, timeoutMs: 5_000 },
  send_mail: { output: Schema.Null, timeoutMs: 15_000 },
};

export const jobs = {
  sendEmail: job({
    name: "send_email",
    does: "Write one mail and send it.",
    input: Schema.Struct({
      kind: Schema.String,
      to: EmailAddress,
      values: Schema.Record(Schema.String, Schema.String),
      path: Schema.NullOr(Schema.String),
    }),
    steps: mailSteps,
  }),
};

// For a mail that a change wants sent. Give it to `startJob`.
export const newMailJob = <K extends EmailKind>(
  { name }: K,
  { to, values, path }: Mail<K>,
  { cause, now }: { readonly cause: string; readonly now: number },
): NewJob =>
  newJob(
    jobs.sendEmail,
    { kind: name, to, values, path: path ?? null },
    { cause: `${name}/${cause}`, now },
  );
