// app: one error shape for every response. RFC 9457 Problem Details.
// No stack traces, no SQL, no library names. The trace ID lets support find the log line.
//
// Each helper returns Hono's typed JSON response with a literal status, so the typed client
// sees every error a route can return, next to its success shape.
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import type { AppEnv } from "./env.ts";

export interface FieldIssue {
  field: string;
  message: string;
}

export interface ProblemBody {
  type: string;
  title: string;
  status: number;
  detail: string | null;
  errors: FieldIssue[] | null;
  traceId: string;
}

interface ProblemInput<Status extends ContentfulStatusCode> {
  readonly status: Status;
  readonly type: string;
  readonly title: string;
  readonly detail?: string;
  readonly errors?: ReadonlyArray<FieldIssue>;
  readonly headers?: Readonly<Record<string, string>>;
}

const PROBLEM_CONTENT_TYPE = "application/problem+json; charset=utf-8";

export const problem = <Status extends ContentfulStatusCode>(
  c: Context<AppEnv>,
  input: ProblemInput<Status>,
) => {
  c.var.event.set("error_type", input.type);

  const body: ProblemBody = {
    type: `https://errors.example.com/${input.type}`,
    title: input.title,
    status: input.status,
    detail: input.detail ?? null,
    errors: input.errors === undefined ? null : [...input.errors],
    traceId: c.var.requestId,
  };

  return c.json(body, input.status, { ...input.headers, "Content-Type": PROBLEM_CONTENT_TYPE });
};

export const problems = {
  unauthenticated: (c: Context<AppEnv>) =>
    problem(c, {
      status: 401,
      type: "unauthenticated",
      title: "Missing or invalid credentials",
      headers: { "WWW-Authenticate": 'Bearer realm="api"' },
    }),
  forbidden: (c: Context<AppEnv>) =>
    problem(c, { status: 403, type: "forbidden", title: "Not allowed" }),
  notFound: (c: Context<AppEnv>) =>
    problem(c, { status: 404, type: "not-found", title: "Not found" }),
  invalid: (c: Context<AppEnv>, errors: ReadonlyArray<FieldIssue>) =>
    problem(c, { status: 422, type: "invalid-input", title: "The input is not valid", errors }),
  malformedJson: (c: Context<AppEnv>) =>
    problem(c, { status: 400, type: "malformed-json", title: "The body is not valid JSON" }),
  internal: (c: Context<AppEnv>) =>
    problem(c, { status: 500, type: "internal", title: "Something went wrong on our side" }),
} as const;
