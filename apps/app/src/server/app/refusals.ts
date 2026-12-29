import type { Context } from "hono";

import {
  type Action,
  type GateCode,
  holdsPublicId,
  type Issue,
  type Refused,
} from "../business/action/action.ts";
import type { Served } from "./door.ts";
import type { AppEnv } from "./env.ts";
import {
  type Asked,
  askedIn,
  CHALLENGE,
  problemBody,
  type ProblemBody,
  type ProblemCode,
  sendProblem,
} from "./problem.ts";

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

type Status = (typeof STATUS)[keyof typeof STATUS];

const statuses: ReadonlyMap<string, Status> = new Map(Object.entries(STATUS));

// One that an action declares itself is a 409: the input was good and the state of the thing said
// no.
export const statusOf = (code: string): Status => statuses.get(code) ?? 409;

type Address = Pick<Served, "ready" | "path" | "query">;

// Each provider has its own name for a scope.
const scopeHeader = (
  { var: { tokenScopes } }: Context<AppEnv>,
  needs: Refused["needs"],
): Readonly<Record<string, string>> =>
  needs === null || tokenScopes === undefined || tokenScopes === null
    ? {}
    : {
        "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${tokenScopes[needs]}"`,
      };

type Reason = Pick<Refused, "code" | "issues" | "retryAfterSeconds" | "needs">;

interface Refusal extends Pick<Refused, "retryAfterSeconds" | "needs"> {
  readonly status: Status;
  readonly body: ProblemBody;
}

const plain = (code: string): Reason => ({
  code,
  issues: [],
  retryAfterSeconds: null,
  needs: null,
});

const toRefusal = ({ code, issues, retryAfterSeconds, needs }: Reason, asked: Asked): Refusal => {
  const status = statusOf(code);
  const errors = code === "invalid-input" ? { errors: issues } : {};

  return {
    status,
    body: problemBody({ status, code, ...errors }, asked),
    retryAfterSeconds,
    needs,
  };
};

const namesThing = (action: Action, field: string): boolean =>
  /^id$|Id$/u.test(field) || holdsPublicId(action, field);

// A bad value in the path, or a bad ID in the query string, is an address that does not exist:
// not-found. Any other field there says how to answer.
const isBadAddress = (issues: ReadonlyArray<Issue>, { ready, path, query }: Address): boolean =>
  issues.some(
    ({ field }) =>
      path.has(field) || (Object.hasOwn(query, field) && namesThing(ready.action, field)),
  );

// The one place that turns a no into a status and a body, for every door.
export const refusalOf = (refused: Refused, address: Address, asked: Asked): Refusal =>
  toRefusal(isBadAddress(refused.issues, address) ? plain("not-found") : refused, asked);

// The caller learns only that a tenant is not there.
export const noteDenied = (c: Context<AppEnv>, { denied, code }: Refused): void => {
  if (denied) {
    c.var.event.set("access_denied", code);
  }
};

export const sendRefusal = (
  c: Context<AppEnv>,
  { status, body, retryAfterSeconds, needs }: Refusal,
) =>
  sendProblem(c, status, body, {
    ...(status === STATUS.unauthenticated && CHALLENGE),
    ...(retryAfterSeconds !== null && { "Retry-After": String(retryAfterSeconds) }),
    ...scopeHeader(c, needs),
  });

export const refuse = (c: Context<AppEnv>, code: ProblemCode) =>
  sendRefusal(c, toRefusal(plain(code), askedIn(c)));
