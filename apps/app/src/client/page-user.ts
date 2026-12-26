import type { Fetcher } from "./api.ts";

// Sends the user that this page was loaded for with every request. The first user stays until the
// page loads again, so after a sign-in in another tab the server can refuse a write from here. Must
// match app/middleware/authenticate.ts. Encoded, because a header cannot hold every character.
export const sendPageUser = (
  currentUser: () => string | undefined,
  fetcher: Fetcher = fetch,
): Fetcher => {
  let loadedFor: string | undefined;

  return (input, init) => {
    loadedFor ??= currentUser();

    const headers = new Headers(init?.headers);

    if (loadedFor !== undefined) {
      headers.set("x-page-user", encodeURIComponent(loadedFor));
    }

    return fetcher(input, { ...init, headers });
  };
};
