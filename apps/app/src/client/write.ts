import { type InvalidateQueryFilters, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { isApiError, writeOptions } from "./api.ts";
import type { PageUser } from "./page-user.ts";

interface Write<Input, Output> {
  readonly pageUser: PageUser;
  // Hand `options` to the typed client, as its second argument. They hold the idempotency key.
  readonly send: (input: Input, options: ReturnType<typeof writeOptions>) => Promise<Output>;
  // The queries that show what the write changed.
  readonly refresh: InvalidateQueryFilters;
}

interface Intent<Input> {
  readonly input: Input;
  readonly key: string;
}

interface Ended<Input> {
  readonly status: "idle" | "saved" | "refused" | "unsure";
  readonly error: Error | null;
  readonly refreshError: Error | null;
  readonly again: Intent<Input> | null;
}

const IDLE = { status: "idle", error: null, refreshError: null, again: null } as const;

// The first call may still run, or this one never reached the action.
const TRY_AGAIN: ReadonlySet<string> = new Set(["idempotency-key-in-use", "rate-limited"]);

// Without a problem body, a proxy answered, and the server may have done the work.
const isRefusal = (error: Error): boolean =>
  isApiError(error) &&
  error.status < 500 &&
  error.problem !== null &&
  !TRY_AGAIN.has(error.problem.code);

const failureOf = async <T>(work: () => Promise<T>): Promise<Error | null> => {
  try {
    await work();

    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error("Failed", { cause: error });
  }
};

// `submit` is always a new thing to do. `retry` sends the last one again with its key, and only
// while its end is "unsure". Neither rejects, so both fit a form action.
export const useWrite = <Input, Output>({ pageUser, send, refresh }: Write<Input, Output>) => {
  const queryClient = useQueryClient();
  // Not isPending: that is from the last render, and two clicks can come before the next one.
  const inFlight = useRef<Promise<Ended<Input>> | null>(null);

  const { data, isPending, mutateAsync } = useMutation({
    // Offline is a failure to show, and no write that goes out hours later.
    networkMode: "always",
    mutationFn: async (intent: Intent<Input>): Promise<Ended<Input>> => {
      const error = await failureOf(() => send(intent.input, writeOptions(intent.key)));

      // The answer belongs to the user from before.
      if (pageUser.hasChanged()) {
        return IDLE;
      }

      if (error !== null) {
        return isRefusal(error)
          ? { ...IDLE, status: "refused", error }
          : { ...IDLE, status: "unsure", error, again: intent };
      }

      const refreshError = await failureOf(() =>
        queryClient.invalidateQueries(refresh, { throwOnError: true }),
      );

      return pageUser.hasChanged() ? IDLE : { ...IDLE, status: "saved", refreshError };
    },
  });

  const { status, error, refreshError, again }: Ended<Input> = data ?? IDLE;

  const start = async (intent: Intent<Input>): Promise<void> => {
    if (inFlight.current === null) {
      inFlight.current = mutateAsync(intent);
      await inFlight.current;
      inFlight.current = null;
    } else {
      await inFlight.current;
    }
  };

  return {
    submit: (input: Input) => start({ input, key: crypto.randomUUID() }),
    retry: async () => {
      if (again !== null) {
        await start(again);
      }
    },
    status: isPending ? "pending" : status,
    error,
    // The write is saved all the same. Only the page still shows old data.
    refreshError,
  } as const;
};
