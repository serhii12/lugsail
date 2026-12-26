import type { Fetcher } from "./api.ts";

export interface PageUser {
  // Only the first user counts, until the page loads again.
  readonly remember: (userId: string) => void;
  readonly send: (fetcher: Fetcher) => Fetcher;
}

const HEADER = "x-page-user";

// Tells the server which user this page was loaded for, so that it can refuse a write after someone
// else signed in from another tab. Must match app/middleware/authenticate.ts. Encoded, because a
// header cannot hold every character.
export const createPageUser = (): PageUser => {
  let loadedFor: string | undefined;

  return {
    remember: (userId) => {
      loadedFor ??= userId;
    },
    send: (fetcher) => (input, init) => {
      const headers = new Headers(init?.headers);

      if (loadedFor !== undefined) {
        headers.set(HEADER, encodeURIComponent(loadedFor));
      }

      return fetcher(input, { ...init, headers });
    },
  };
};
