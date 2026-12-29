import { type InvalidateQueryFilters, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { isApiError, writeOptions } from "./api.ts";
import type { PageUser } from "./page-user.ts";

interface Write<Input, Output> {
  readonly pageUser: PageUser;
  // Hand `options` to the typed client, as its second argument. They hold the idempotency key.
  readonly send: (input: Input, options: ReturnType<typeof writeOptions>) => Promise<Output>;
  // The queries that show what the write changed.
  readonly refresh: InvalidateQueryFilters;
  // After the refresh, also when that failed. Never after the form is gone or the user changed.
  // A form that was only hidden when the write ended gets it when it shows again.
  readonly onSaved?: (data: Output) => void;
}

interface Intent<Input> {
  readonly input: Input;
  readonly key: string;
}

interface Ended<Status extends string, Input, Output> {
  readonly status: Status;
  readonly data: Output;
  readonly error: Error | null;
  readonly refreshError: Error | null;
  readonly again: Intent<Input> | null;
}

type End<Input, Output> =
  | Ended<"idle" | "refused" | "unsure", Input, undefined>
  | Ended<"saved", Input, Output>;

const NOTHING = { data: undefined, error: null, refreshError: null, again: null } as const;
const IDLE = { ...NOTHING, status: "idle" } as const;
const PENDING = { ...NOTHING, status: "pending" } as const;

// The first call may still run, or this one never reached the action.
const TRY_AGAIN: ReadonlySet<string> = new Set(["idempotency-key-in-use", "rate-limited"]);

// Without a problem body, a proxy answered, and the server may have done the work.
const isRefusal = (error: Error): boolean =>
  isApiError(error) &&
  error.status < 500 &&
  error.problem !== null &&
  !TRY_AGAIN.has(error.problem.code);

type Tried<T> = { readonly data: T; readonly error: null } | { readonly error: Error };

const attempt = async <T>(work: () => Promise<T>): Promise<Tried<T>> => {
  try {
    return { data: await work(), error: null };
  } catch (error) {
    return { error: error instanceof Error ? error : new Error("Failed", { cause: error }) };
  }
};

const useSending = <Input, Output>({ pageUser, send, refresh }: Write<Input, Output>) => {
  const queryClient = useQueryClient();
  // A ref too, because the state is from the last render, and a click can come before the next one.
  const unsure = useRef<Intent<Input> | null>(null);

  const { data, isPending, mutateAsync } = useMutation({
    // Offline is a failure to show, and no write that goes out hours later.
    networkMode: "always",
    mutationFn: async (intent: Intent<Input>): Promise<End<Input, Output>> => {
      const isRetry = unsure.current === intent;
      const sent = await attempt(() => send(intent.input, writeOptions(intent.key)));
      const isUnsure = sent.error !== null && !isRefusal(sent.error);

      unsure.current = isUnsure ? intent : null;

      // The answer belongs to the user from before.
      if (pageUser.hasChanged()) {
        return IDLE;
      }

      if (isUnsure) {
        return { ...NOTHING, status: "unsure", error: sent.error, again: intent };
      }

      // A refused retry does not say whether the first try worked, but the data does.
      const { error: refreshError } =
        sent.error === null || isRetry
          ? await attempt(() => queryClient.invalidateQueries(refresh, { throwOnError: true }))
          : NOTHING;

      if (pageUser.hasChanged()) {
        return IDLE;
      }

      return sent.error === null
        ? { ...NOTHING, status: "saved", data: sent.data, refreshError }
        : { ...NOTHING, status: "refused", error: sent.error, refreshError };
    },
  });

  const end: End<Input, Output> = data ?? IDLE;

  return { unsure, end, now: isPending ? PENDING : end, mutateAsync };
};

// React also runs the cleanup when `<Activity>` or a Suspense fallback only hides the form, and the
// setup when it shows again. A form that is gone never gets there, so what waits never runs.
const useWhenOnPage = () => {
  const isOnPage = useRef(false);
  const waiting = useRef<Array<() => void>>([]);

  // Not `useEffect`: its cleanup can run a moment after the page is gone.
  useLayoutEffect(() => {
    isOnPage.current = true;

    for (const work of waiting.current.splice(0)) {
      work();
    }

    return () => {
      isOnPage.current = false;
    };
  }, []);

  return (work: () => void): void => {
    if (isOnPage.current) {
      work();
    } else {
      waiting.current.push(work);
    }
  };
};

// `submit` is a new thing to do, and does nothing while the last one is "unsure". `retry` sends that
// one again with its key. Both reject only when `onSaved` throws or the input cannot be copied.
export const useWrite = <Input, Output>(write: Write<Input, Output>) => {
  const { pageUser, onSaved } = write;
  const { unsure, end, now, mutateAsync } = useSending(write);
  const hasChanged = useSyncExternalStore(pageUser.subscribe, pageUser.hasChanged);
  const inFlight = useRef<Promise<void> | null>(null);
  const whenOnPage = useWhenOnPage();

  const run = async (intent: Intent<Input>): Promise<void> => {
    const ended = await mutateAsync(intent);

    if (ended.status === "saved") {
      whenOnPage(() => {
        if (!pageUser.hasChanged()) {
          onSaved?.(ended.data);
        }
      });
    }
  };

  const start = async (intent: Intent<Input>): Promise<void> => {
    if (pageUser.hasChanged()) {
      return;
    }

    if (inFlight.current === null) {
      inFlight.current = run(intent).finally(() => {
        inFlight.current = null;
      });
    }

    await inFlight.current;
  };

  const { status, data, error, refreshError } = hasChanged ? IDLE : now;

  return {
    submit: async (input: Input): Promise<void> => {
      if (unsure.current === null) {
        // A copy, because a retry must send the same body, whatever the page does with its own.
        await start({ input: structuredClone(input), key: crypto.randomUUID() });
      }
    },
    // One that a page kept from an earlier render may belong to a try that has ended.
    retry: async (): Promise<void> => {
      if (end.again !== null && end.again === unsure.current) {
        await start(end.again);
      }
    },
    status,
    // What the server answered, only while "saved".
    data,
    error,
    // Only the page still shows old data then.
    refreshError,
  };
};
