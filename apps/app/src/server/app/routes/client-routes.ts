// The route IDs that the browser may report. Must match the client's route tree. A type test
// fails when they differ, because the server cannot import client code.
export const CLIENT_ROUTES = ["__root__", "/", "/_app", "/_app/home", "/signin"] as const;
