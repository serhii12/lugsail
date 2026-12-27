// app: one error shape for every response. RFC 9457 Problem Details, with a code in place of the
// title and detail, because only the client knows the language of the reader.
// No stack traces, no SQL, no library names. The trace ID lets support find the log line.
//
// Each helper returns Hono's typed JSON response with a literal status, so the typed client
// sees every error a route can return, next to its success shape.
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import type { GateCode } from "../business/action/action.ts";
import type { FieldIssue } from "../foundation/field-issues.ts";
import type { AppEnv } from "./env.ts";

// Every reason the API can say no, but for the codes that an action declares. The client has a text
// for each one, and does not compile without it.
export type ProblemCode =
  | GateCode
  // A page of one user wrote with the cookie of another.
  | "session-changed"
  | "malformed-json"
  | "unsupported-media-type"
  | "body-too-large"
  | "rate-limited"
  | "internal";

// For a browser: send the person to `payAt`. Whoever has the `id` may read the order.
interface PaymentAsk {
  pay: "checkout";
  id: string;
  payAt: string;
}

export interface ProblemBody {
  type: string;
  status: number;
  // A ProblemCode, or a code of an action, which needs a text with no placeholder.
  code: string;
  errors: FieldIssue[] | null;
  traceId: string;
}

// The answer to a call that must be paid for first.
export interface PaymentProblem extends ProblemBody {
  status: 402;
  code: "payment-required";
  payment: PaymentAsk;
}

interface ProblemInput<Status extends ContentfulStatusCode, Code extends string = ProblemCode> {
  readonly status: Status;
  readonly code: Code;
  readonly errors?: ReadonlyArray<FieldIssue>;
  readonly headers?: Readonly<Record<string, string>>;
}

const PROBLEM_CONTENT_TYPE = "application/problem+json; charset=utf-8";

// The address of a code in the Markdown list of the API. Without a valid origin, the path alone.
const typeOf = (origin: string, code: string): string => {
  const path = `/api/actions.md#${code}`;

  return URL.canParse(origin) ? new URL(path, origin).href : path;
};

const bodyOf = <Status extends ContentfulStatusCode, Code extends string>(
  c: Context<AppEnv>,
  { status, code, errors }: ProblemInput<Status, Code>,
) => {
  c.var.event.set("error_type", code);

  return {
    type: typeOf(c.env.APP_ORIGIN, code),
    status,
    code,
    errors: errors === undefined ? null : [...errors],
    traceId: c.var.requestId,
  };
};

// Only for a code that may come from an action. Everything else uses problem.
export const anyProblem = <Status extends ContentfulStatusCode>(
  c: Context<AppEnv>,
  input: ProblemInput<Status, string>,
) => {
  const body: ProblemBody = bodyOf(c, input);

  return c.json(body, input.status, { ...input.headers, "Content-Type": PROBLEM_CONTENT_TYPE });
};

export const paymentProblem = (c: Context<AppEnv>, payment: PaymentAsk) => {
  const body: PaymentProblem = {
    ...bodyOf(c, { status: 402, code: "payment-required" }),
    payment,
  };

  return c.json(body, 402, { "Content-Type": PROBLEM_CONTENT_TYPE });
};

export const problem = <Status extends ContentfulStatusCode>(
  c: Context<AppEnv>,
  input: ProblemInput<Status>,
) => anyProblem(c, input);

export const problems = {
  unauthenticated: (c: Context<AppEnv>) =>
    problem(c, {
      status: 401,
      code: "unauthenticated",
      headers: { "WWW-Authenticate": 'Bearer realm="api"' },
    }),
  forbidden: (c: Context<AppEnv>) => problem(c, { status: 403, code: "forbidden" }),
  notFound: (c: Context<AppEnv>) => problem(c, { status: 404, code: "not-found" }),
  invalid: (c: Context<AppEnv>, errors: ReadonlyArray<FieldIssue>) =>
    problem(c, { status: 422, code: "invalid-input", errors }),
  malformedJson: (c: Context<AppEnv>) => problem(c, { status: 400, code: "malformed-json" }),
  internal: (c: Context<AppEnv>) => problem(c, { status: 500, code: "internal" }),
} as const;
