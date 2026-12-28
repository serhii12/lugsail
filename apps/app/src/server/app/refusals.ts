import type { Context } from "hono";

import type { GateCode, Refused } from "../business/action/action.ts";
import type { AppEnv } from "./env.ts";
import { anyProblem, type ProblemCode, problems } from "./problem.ts";

// The status of each code that the API can answer with. Every ProblemCode has one.
export const STATUS = {
  "body-too-large": 413,
  "bot-check-failed": 403,
  "client-required": 403,
  forbidden: 403,
  "idempotency-key-in-use": 409,
  "idempotency-key-required": 400,
  "idempotency-key-reused": 422,
  "insufficient-scope": 403,
  internal: 500,
  "invalid-input": 422,
  "malformed-json": 400,
  "needs-confirmation": 403,
  "not-found": 404,
  "payment-required": 402,
  "rate-limited": 429,
  "session-changed": 409,
  "unsupported-media-type": 415,
  unauthenticated: 401,
} as const satisfies Record<ProblemCode, number> & Record<GateCode, number>;

const statuses: ReadonlyMap<string, (typeof STATUS)[keyof typeof STATUS]> = new Map(
  Object.entries(STATUS),
);

// The status of a code. A code that no entry names is a 409, as refuse gives it.
export const statusOf = (code: string): (typeof STATUS)[keyof typeof STATUS] =>
  statuses.get(code) ?? 409;

// RFC 6750 says how to tell software which scope it needs. Each provider has its own name for it.
const scopeHeader = (
  { var: { tokenScopes } }: Context<AppEnv>,
  needs: Refused["needs"],
): Readonly<Record<string, string>> =>
  needs === null || tokenScopes === undefined || tokenScopes === null
    ? {}
    : {
        "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${tokenScopes[needs]}"`,
      };

// The one place that turns a code into a response. A code that an action declares itself is a 409,
// because the input was good and the state of the thing said no.
export const refuse = (
  c: Context<AppEnv>,
  code: string,
  {
    issues = [],
    retryAfterSeconds = null,
    needs = null,
  }: Partial<Pick<Refused, "issues" | "retryAfterSeconds" | "needs">> = {},
) => {
  if (code === "unauthenticated") {
    return problems.unauthenticated(c);
  }

  if (code === "invalid-input") {
    return problems.invalid(c, issues);
  }

  return anyProblem(c, {
    status: statusOf(code),
    code,
    headers: {
      ...(retryAfterSeconds !== null && { "Retry-After": String(retryAfterSeconds) }),
      ...scopeHeader(c, needs),
    },
  });
};
