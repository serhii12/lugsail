// client: one queryOptions per resource. Loaders prefetch with these, components read with
// useSuspenseQuery, mutations invalidate by these keys. One place per cache key.
import { queryOptions } from "@tanstack/react-query";

import { type Api, call } from "./api.ts";

const queryKeys = {
  me: ["me"] as const,
};

export const meQuery = (api: Api) =>
  queryOptions({
    queryKey: queryKeys.me,
    queryFn: () => call(api.v1.me.$get()),
    staleTime: 60_000,
    // Someone may have signed in from another tab while this one was in the background.
    refetchOnWindowFocus: "always",
  });
