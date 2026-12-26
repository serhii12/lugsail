import type { JSONValue } from "hono/utils/types";

import type { Fetcher } from "./api.ts";
import { readProblem } from "./problem.ts";

export interface PageUser {
  // Only the first user counts, until the page loads again.
  readonly remember: (userId: string) => void;
  // The form that the header and the hidden field of a form carry. Empty before anyone is known.
  readonly encoded: () => string;
  // True for good once the server said that someone else signed in. Only a reload helps then.
  readonly hasChanged: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
  readonly send: (fetcher: Fetcher) => Fetcher;
}

const saysChanged = async (response: Response): Promise<boolean> => {
  if (response.status !== 409) {
    return false;
  }

  const body = await response
    .clone()
    .json<JSONValue>()
    .catch(() => undefined);

  return readProblem(body)?.code === "session-changed";
};

// Tells the server which user this page was loaded for, so that it refuses the page after someone
// else signed in from another tab. Must match app/browser.ts. Encoded, because a header cannot hold
// every character.
export const createPageUser = (): PageUser => {
  let loadedFor: string | undefined;
  let changed = false;
  const listeners = new Set<() => void>();

  return {
    remember: (userId) => {
      loadedFor ??= userId;
    },
    encoded: () => encodeURIComponent(loadedFor ?? ""),
    hasChanged: () => changed,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    send: (fetcher) => async (input, init) => {
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );

      if (loadedFor !== undefined) {
        headers.set("x-page-user", encodeURIComponent(loadedFor));
      }

      const response = await fetcher(input, { ...init, headers });

      if (!changed && (await saysChanged(response))) {
        changed = true;

        for (const listener of listeners) {
          listener();
        }
      }

      return response;
    },
  };
};
