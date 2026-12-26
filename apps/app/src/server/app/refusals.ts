import type { Context } from "hono";

import type { GateCode, Refused } from "../business/action/action.ts";
import type { Ask } from "../business/payments/payments.ts";
import type { AppEnv } from "./env.ts";
import { anyProblem, problem, type ProblemCode, problems } from "./problem.ts";

const STATUS = {
  "bot-check-failed": 403,
  forbidden: 403,
  "idempotency-key-in-use": 409,
  "idempotency-key-required": 400,
  "idempotency-key-reused": 422,
  "invalid-input": 422,
  "needs-confirmation": 403,
  "not-found": 404,
  "payment-required": 402,
  "session-changed": 409,
  unauthenticated: 401,
} as const satisfies Partial<Record<ProblemCode, number>> & Record<GateCode, number>;

const statuses: ReadonlyMap<string, (typeof STATUS)[keyof typeof STATUS]> = new Map(
  Object.entries(STATUS),
);

// The one place that turns a code into a response. A code that an action declares itself is a 409,
// because the input was good and the state of the thing said no.
export const refuse = (
  c: Context<AppEnv>,
  code: string,
  {
    issues = [],
    retryAfterSeconds = null,
  }: Partial<Pick<Refused, "issues" | "retryAfterSeconds">> = {},
) => {
  if (code === "unauthenticated") {
    return problems.unauthenticated(c);
  }

  if (code === "invalid-input") {
    return problems.invalid(c, issues);
  }

  return anyProblem(c, {
    status: statuses.get(code) ?? 409,
    code,
    ...(retryAfterSeconds !== null && { headers: { "Retry-After": String(retryAfterSeconds) } }),
  });
};

export const askToPay = (c: Context<AppEnv>, ask: Ask) =>
  problem(c, { status: STATUS["payment-required"], code: "payment-required", payment: ask });
