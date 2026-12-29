import { QueryClient } from "@tanstack/react-query";

import { isApiError } from "./api.ts";

// Client errors (4xx) do not get better on retry.
const shouldRetry = (failureCount: number, error: Error): boolean =>
  failureCount < 2 && !(isApiError(error) && error.status < 500);

export const createQueryClient = (): QueryClient =>
  new QueryClient({
    defaultOptions: {
      queries: { retry: shouldRetry, refetchOnWindowFocus: true },
      mutations: { retry: false },
    },
  });
