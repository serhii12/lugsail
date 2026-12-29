import { hc, parseResponse, DetailedError, type ClientResponse } from "hono/client";

import type { AppType } from "../server/app/app.ts";
import type { PaymentProblem, ProblemBody } from "../server/app/problem.ts";
import type { PageUser } from "./page-user.ts";
import { readProblem } from "./problem.ts";
import { traceHeaders } from "./telemetry.ts";

export type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export const createApi = (baseUrl: string, fetcher: Fetcher) =>
  hc<AppType>(baseUrl, {
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      fetcher(input, { ...init, credentials: "same-origin" }),
    headers: traceHeaders,
  });

export type Api = ReturnType<typeof createApi>;

export const pageApi = (pageUser: PageUser): Api => createApi("/api", pageUser.send(fetch));

// Must be longer than LONGEST_REQUEST_MS in app/deadline.ts, or a page stops before the server does.
const WRITE_MS = 25_000;

export const writeOptions = (idempotencyKey: string) => ({
  headers: { "idempotency-key": idempotencyKey },
  init: { signal: AbortSignal.timeout(WRITE_MS) },
});

export class ApiError extends Error {
  override readonly name = "ApiError";

  constructor(
    readonly status: number,
    readonly problem: ProblemBody | PaymentProblem | null,
    // A write then needs the same idempotency key.
    readonly retryAfterSeconds: number | undefined,
  ) {
    super(`Request failed with HTTP ${status}, ${problem?.code ?? "no code"}`);
  }
}

// A proxy may send a date in place of seconds, which counts as no answer.
const secondsToWait = ({ headers }: Pick<Response, "headers">): number | undefined => {
  const value = headers.get("retry-after") ?? "";

  return /^\d+$/u.test(value) ? Number(value) : undefined;
};

// Every route answers with JSON or an empty 204. A proxy or the login page of a network may not.
const isOurs = ({ status, headers }: Pick<Response, "status" | "headers">): boolean =>
  status === 204 || /^application\/json\b/iu.test(headers.get("content-type") ?? "");

export const call = async <R extends ClientResponse<unknown>>(pending: Promise<R>) => {
  const response = await pending;

  if (response.ok && !isOurs(response)) {
    throw new ApiError(response.status, null, undefined);
  }

  try {
    return await parseResponse(response);
  } catch (error) {
    if (error instanceof DetailedError) {
      throw new ApiError(
        Number(error.statusCode),
        readProblem(error.detail?.data),
        secondsToWait(response),
      );
    }

    throw error;
  }
};

export const isApiError = (error: Error, status?: number): error is ApiError =>
  error instanceof ApiError && (status === undefined || error.status === status);
