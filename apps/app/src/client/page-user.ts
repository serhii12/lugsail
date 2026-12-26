import type { Fetcher } from "./api.ts";

export interface PageUser {
  // Only the first user counts, until the page loads again.
  readonly remember: (userId: string) => void;
  // The form that the header and the hidden field of a form carry. Empty before anyone is known.
  readonly encoded: () => string;
  readonly send: (fetcher: Fetcher) => Fetcher;
}

// Tells the server which user this page was loaded for, so that it can refuse a write after someone
// else signed in from another tab. Must match app/browser.ts. Encoded, because a header cannot hold
// every character.
export const createPageUser = (): PageUser => {
  let loadedFor: string | undefined;

  return {
    remember: (userId) => {
      loadedFor ??= userId;
    },
    encoded: () => encodeURIComponent(loadedFor ?? ""),
    send: (fetcher) => (input, init) => {
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );

      if (loadedFor !== undefined) {
        headers.set("x-page-user", encodeURIComponent(loadedFor));
      }

      return fetcher(input, { ...init, headers });
    },
  };
};
