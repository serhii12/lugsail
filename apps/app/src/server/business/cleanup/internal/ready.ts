import { Clock, Effect } from "effect";

import { Auth } from "../../auth/auth.ts";
import { IdempotencyStore } from "../../idempotency/idempotency.ts";
import { implementJob } from "../../jobs/jobs.ts";
import { JobStore } from "../../jobs/store.ts";
import { OrderStore } from "../../orders/orders.ts";
import { jobs, JOBS_KEPT_MS, UNPAYABLE_AFTER_MS } from "../cleanup.ts";

const now = Clock.currentTimeMillis;

export const cleanup = {
  purgeSessions: implementJob(jobs.purgeSessions, {
    purge: () => Auth.use((auth) => auth.purgeSessions).pipe(Effect.as(null)),
  }),
  purgeSignIns: implementJob(jobs.purgeSignIns, {
    purge: () => Auth.use((auth) => auth.purgeAttempts).pipe(Effect.as(null)),
  }),
  purgeKeys: implementJob(jobs.purgeKeys, {
    purge: () =>
      Effect.flatMap(now, (at) => IdempotencyStore.use((store) => store.purge(at))).pipe(
        Effect.as(null),
      ),
  }),
  purgeOrders: implementJob(jobs.purgeOrders, {
    purge: () =>
      Effect.flatMap(now, (at) =>
        OrderStore.use((store) => store.purge(at - UNPAYABLE_AFTER_MS)),
      ).pipe(Effect.as(null)),
  }),
  purgeJobs: implementJob(jobs.purgeJobs, {
    purge: () =>
      Effect.flatMap(now, (at) => JobStore.use((store) => store.purge(at - JOBS_KEPT_MS))).pipe(
        Effect.as(null),
      ),
  }),
};
