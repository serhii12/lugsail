import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import type { GateCode } from "../business/action/action.ts";
import type { FieldIssue } from "../foundation/field-issues.ts";
import type { AppEnv } from "./env.ts";

export type ProblemCode =
  | GateCode
  // A page of one user wrote with the cookie of another.
  | "session-changed"
  | "malformed-json"
  | "unsupported-media-type"
  | "body-too-large"
  | "rate-limited"
  | "internal";

// Whoever has the `id` may read the order.
interface PaymentAsk {
  pay: "checkout";
  id: string;
  payAt: string;
}

// No stack traces, no SQL, no library names. A code and no sentence, because only the client knows
// the language of the reader.
export interface ProblemBody {
  type: string;
  status: number;
  // A code of an action needs a text with no placeholder.
  code: string;
  errors: FieldIssue[] | null;
  traceId: string;
}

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

// Without a valid origin, the path alone.
const typeOf = (origin: string, code: string): string => {
  const path = `/api/actions.md#${code}`;

  return URL.canParse(path, origin) ? new URL(path, origin).href : path;
};

export interface Asked {
  readonly origin: string;
  readonly traceId: string;
}

export const askedIn = ({ env, var: { requestId } }: Context<AppEnv>): Asked => ({
  origin: env.APP_ORIGIN,
  traceId: requestId,
});

export const problemBody = <Status extends ContentfulStatusCode, Code extends string>(
  { status, code, errors }: Omit<ProblemInput<Status, Code>, "headers">,
  { origin, traceId }: Asked,
) => ({
  type: typeOf(origin, code),
  status,
  code,
  errors: errors === undefined ? null : [...errors],
  traceId,
});

// Only for a body whose code may come from an action. Everything else uses problem.
export const sendProblem = <Status extends ContentfulStatusCode>(
  c: Context<AppEnv>,
  status: Status,
  body: ProblemBody,
  headers: Readonly<Record<string, string>> = {},
) => {
  c.var.event.set("error_type", body.code);

  return c.json(body, status, { ...headers, "Content-Type": PROBLEM_CONTENT_TYPE });
};

export const paymentProblem = (c: Context<AppEnv>, payment: PaymentAsk) => {
  const body: PaymentProblem = {
    ...problemBody({ status: 402, code: "payment-required" }, askedIn(c)),
    payment,
  };

  c.var.event.set("error_type", body.code);

  return c.json(body, 402, { "Content-Type": PROBLEM_CONTENT_TYPE });
};

export const problem = <Status extends ContentfulStatusCode>(
  c: Context<AppEnv>,
  input: ProblemInput<Status>,
) => sendProblem(c, input.status, problemBody(input, askedIn(c)), input.headers);

export const CHALLENGE = { "WWW-Authenticate": 'Bearer realm="api"' } as const;

export const problems = {
  unauthenticated: (c: Context<AppEnv>) =>
    problem(c, {
      status: 401,
      code: "unauthenticated",
      headers: CHALLENGE,
    }),
  forbidden: (c: Context<AppEnv>) => problem(c, { status: 403, code: "forbidden" }),
  notFound: (c: Context<AppEnv>) => problem(c, { status: 404, code: "not-found" }),
  invalid: (c: Context<AppEnv>, errors: ReadonlyArray<FieldIssue>) =>
    problem(c, { status: 422, code: "invalid-input", errors }),
  malformedJson: (c: Context<AppEnv>) => problem(c, { status: 400, code: "malformed-json" }),
  internal: (c: Context<AppEnv>) => problem(c, { status: 500, code: "internal" }),
} as const;
