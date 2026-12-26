import type { Context } from "hono";

import type { GateCode, Issue } from "../business/action/action.ts";
import type { AppEnv } from "./env.ts";
import { problem, problems } from "./problem.ts";

// Codes that only this door can answer with. A page of one user wrote with the cookie of another.
export type DoorCode = "session-changed";

const STATUS = {
  "bot-check-failed": 403,
  forbidden: 403,
  "idempotency-key-in-use": 409,
  "idempotency-key-required": 400,
  "idempotency-key-reused": 422,
  "invalid-input": 422,
  "needs-confirmation": 403,
  "not-found": 404,
  "session-changed": 409,
  unauthenticated: 401,
} as const satisfies Record<GateCode | DoorCode, number>;

const statuses: ReadonlyMap<string, (typeof STATUS)[keyof typeof STATUS]> = new Map(
  Object.entries(STATUS),
);

// The one place that turns a code into a response. A code that an action declares itself is a 409,
// because the input was good and the state of the thing said no.
export const refuse = (c: Context<AppEnv>, code: string, issues: ReadonlyArray<Issue> = []) => {
  if (code === "unauthenticated") {
    return problems.unauthenticated(c);
  }

  if (code === "invalid-input") {
    return problems.invalid(c, issues);
  }

  return problem(c, {
    status: statuses.get(code) ?? 409,
    type: code,
    title: code,
    ...(code === "idempotency-key-in-use" && { headers: { "Retry-After": "1" } }),
  });
};
