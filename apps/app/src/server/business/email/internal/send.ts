import { Clock, Effect, Option, Schema } from "effect";

import { loadCatalog } from "../../../../language/language.ts";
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

// 401 and 403 are about the key, the domain of the sender or the request, never about one mail. The owner
// can fix those while the job still waits.
const mayPass = (status: number, name: string | null): boolean =>
  status < 400 ||
  [401, 403, 429].includes(status) ||
  status >= 500 ||
  (status === 409 && name === "concurrent_idempotent_requests");

// The ID is the only proof that Resend took the mail.
const decodeSent = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String.check(Schema.isMinLength(1)) })),
);

interface Refusal {
  readonly status: number;
  // Null for an answer that is not from the API of Resend, but from what stands before it.
  readonly name: string | null;
  readonly retryAfter: string | null;
}

// Resend uses the same name with more than one status, so the code has both. A daily quota starts again
// at midnight UTC.
const failureFrom = ({ status, name, retryAfter }: Refusal, now: number): StepFailed => {
  const seconds = Number(retryAfter ?? "");

  return new StepFailed({
    outcome: mayPass(status, name) ? "retry" : "give-up",
    code: ["mail", status, ...(name === null ? [] : [name.replaceAll("_", "-")])].join("-"),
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
    const { messages } = yield* Effect.promise(() => loadCatalog("en"));

    const { ok, status, headers, text } = yield* Effect.tryPromise({
      try: (signal) =>
        request(SEND_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
            "idempotency-key": key,
            // Resend refuses a request without one, and not every host sends one by itself. Encoded, because
            // a header takes no name such as Café.
            "user-agent": `${encodeURIComponent(messages.app.name)}/1.0`,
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

    const name = Option.getOrNull(decodeProblem(text))?.name ?? null;

    const refusal = { status, name, retryAfter: headers.get("retry-after") };

    return yield* ok && Option.isSome(decodeSent(text))
      ? Effect.void
      : Effect.fail(failureFrom(refusal, yield* Clock.currentTimeMillis));
  }).pipe(Effect.withSpan("resend.emails.send"));
