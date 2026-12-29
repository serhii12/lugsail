import type { JSONValue } from "hono/utils/types";

import type { Fetcher } from "./api.ts";
import { readProblem } from "./problem.ts";

export interface PageUser {
  // Only the first user counts, until the page loads again.
  readonly remember: (userId: string) => void;
  readonly encoded: () => string;
  // True for good. Only a reload helps then.
  readonly hasChanged: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
  // Such as after a sign-out in another tab.
  readonly whenSignedOut: (listener: () => void) => void;
  readonly send: (fetcher: Fetcher) => Fetcher;
}

const saysChanged = async (response: Response): Promise<boolean> => {
  if (response.status !== 409) {
    return false;
  }

  const body = await response
    .clone()
    .text()
    .then((text): JSONValue => JSON.parse(text))
    .catch(() => undefined);

  return readProblem(body)?.code === "session-changed";
};

const headersOf = (...[input, init]: Parameters<Fetcher>): Headers =>
  new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));

// The server refuses the page after someone else signed in from another tab. Must match
// app/browser.ts. Encoded, because a header cannot hold every character.
export const createPageUser = (): PageUser => {
  let loadedFor: string | undefined;
  let changed = false;
  let signedOut: (() => void) | undefined;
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
    whenSignedOut: (listener) => {
      signedOut = listener;
    },
    send: (fetcher) => async (input, init) => {
      const headers = headersOf(input, init);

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

      if (response.status === 401 && loadedFor !== undefined) {
        signedOut?.();
      }

      return response;
    },
  };
};
