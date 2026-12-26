import { Clock, Effect, Option, Schema } from "effect";

import { StepFailed } from "../../jobs/jobs.ts";
import type { Written } from "../email.ts";

const SEND_URL = "https://api.resend.com/emails";
const DAY_MS = 24 * 60 * 60 * 1_000;

export type SendRequest = (
  url: string,
  init: {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body: string;
    readonly redirect: "manual";
    readonly signal: AbortSignal;
  },
) => Promise<Response>;

const decodeProblem = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ name: Schema.String })),
);

const mayPass = (status: number, name: string): boolean =>
  status === 429 || status >= 500 || (status === 409 && name === "concurrent_idempotent_requests");

interface Refusal {
  readonly status: number;
  readonly name: string;
  readonly retryAfter: string | null;
}

// Resend refuses for one of three reasons: it is busy, the quota is used up, or the mail or the key is
// wrong. Only the last one never changes. A daily quota starts again at midnight UTC.
const failureFrom = ({ status, name, retryAfter }: Refusal, now: number): StepFailed => {
  const seconds = Number(retryAfter ?? "");

  return new StepFailed({
    outcome: mayPass(status, name) ? "retry" : "give-up",
    code: `mail-${name.replaceAll("_", "-")}`,
    afterMs:
      name === "daily_quota_exceeded"
        ? DAY_MS - (now % DAY_MS)
        : (Number.isFinite(seconds) ? seconds : 0) * 1_000,
  });
};

const unreachable = () => new StepFailed({ outcome: "retry", code: "mail-unreachable" });

export const sendMail = (
  { apiKey, request }: { readonly apiKey: string; readonly request: SendRequest },
  { to, replyTo, ...mail }: Written,
  key: string,
): Effect.Effect<void, StepFailed> =>
  Effect.gen(function* () {
    const { ok, status, headers, text } = yield* Effect.tryPromise({
      try: (signal) =>
        request(SEND_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
            "idempotency-key": key,
          },
          body: JSON.stringify({
            ...mail,
            to: [to],
            ...(replyTo !== null && { reply_to: replyTo }),
          }),
          redirect: "manual",
          signal,
        }).then((response) =>
          response.text().then((body) => ({
            ok: response.ok,
            status: response.status,
            headers: response.headers,
            text: body,
          })),
        ),
      catch: unreachable,
    });

    const name = Option.match(decodeProblem(text), {
      onNone: () => `status-${status}`,
      onSome: (problem) => problem.name,
    });

    const refusal = { status, name, retryAfter: headers.get("retry-after") };

    return yield* ok
      ? Effect.void
      : Effect.fail(failureFrom(refusal, yield* Clock.currentTimeMillis));
  }).pipe(Effect.withSpan("resend.emails.send"));
