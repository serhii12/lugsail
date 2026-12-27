import { hc, parseResponse, DetailedError, type ClientResponse } from "hono/client";

import type { AppType } from "../server/app/app.ts";
// client: the typed API. Every request and response type comes from the server's AppType.
// The browser sends the session cookie (same origin). It never sees a token.
import type { PaymentProblem, ProblemBody } from "../server/app/problem.ts";
import type { PageUser } from "./page-user.ts";
import { readProblem } from "./problem.ts";
import { traceHeaders } from "./telemetry.ts";

export type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export const createApi = (baseUrl = "/api", fetcher: Fetcher = fetch) =>
  hc<AppType>(baseUrl, {
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      fetcher(input, { ...init, credentials: "same-origin" }),
    headers: traceHeaders,
  });

export type Api = ReturnType<typeof createApi>;

// The typed client for this page, which sends the id of the page user with each call.
export const pageApi = (pageUser: PageUser, baseUrl = "/api"): Api =>
  createApi(baseUrl, pageUser.send(fetch));

// One error type for the UI. The problem body is the server's RFC 9457 shape.
export class ApiError extends Error {
  override readonly name = "ApiError";

  constructor(
    readonly status: number,
    readonly problem: ProblemBody | PaymentProblem | null,
    // When the server says that the same request may work. A write then needs the same idempotency key.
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

// Resolves to the success body, typed per route. Any error status throws ApiError.
export const call = async <R extends ClientResponse<unknown>>(pending: Promise<R>) => {
  const response = await pending;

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
