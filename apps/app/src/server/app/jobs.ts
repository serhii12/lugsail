import { Cause, Effect, Exit, Layer, ManagedRuntime } from "effect";

import type { HostEnv } from "../../../hosting/host.ts";
import { MAX_RUNNING_JOBS } from "../../../settings.ts";
import { cleanup } from "../business/cleanup/ready.ts";
import type { Email } from "../business/email/email.ts";
import { sendEmail } from "../business/email/ready.ts";
import {
  type Budget,
  declaredJobs,
  type Job,
  JobWake,
  type ReadyJob,
  runDueJobs,
  type StepEnd,
} from "../business/jobs/jobs.ts";
import type { JobStore } from "../business/jobs/store.ts";
import type { Orders } from "../business/orders/orders.ts";
import { orderJobs, saleJobs, type StripeNews } from "../business/orders/ready.ts";
import type { OrderStore } from "../business/orders/store.ts";
import type { Payments } from "../business/payments/payments.ts";
import { summarizeFailure } from "../foundation/failure.ts";
import { attempt } from "../foundation/guard.ts";
import { createWideEvent, emit, emitError, type FieldValue } from "../foundation/telemetry.ts";
import { type HostTracing, tracingLayer } from "../foundation/tracing.ts";
import { allServices, type HostParts, type Services } from "./services.ts";

// Every job of the product. The start-up fails when one is missing here.
export const readyJobs: ReadonlyArray<ReadyJob<Services>> = [
  ...Object.values(cleanup),
  ...orderJobs,
  ...saleJobs,
  sendEmail,
];

// Leaves it to the schedule.
export const noWake: Layer.Layer<JobWake> = Layer.succeed(JobWake)({ soon: Effect.void });

// For a host that ends while the server runs, such as in a deploy.
interface Ending {
  // Once it ends, no other step starts.
  readonly closing: AbortSignal;
  // Cuts off the steps that still run then. Each one is given back, for another server to try again.
  readonly cut: AbortSignal;
}

// `E` is what this host gives beyond a HostEnv.
export type RunJobs<E = HostEnv> = (
  env: E & HostEnv,
  budget: Pick<Budget, "forMs" | "atOnce" | "atMost">,
  ending?: Ending,
) => Promise<void>;

const fieldsOf = (end: StepEnd) => ({
  job_name: end.job,
  job_step: end.step,
  job_ref: end.ref,
  job_tries: end.tries,
  job_outcome: end.outcome,
  job_failed: end.outcome === "failed",
  job_code: end.code,
  job_note: end.note,
  error_name: end.error,
  duration_ms: end.durationMs,
});

interface JobDependencies<E, R> extends HostParts {
  readonly services: (env: E & HostEnv) => Layer.Layer<R | JobStore | OrderStore>;
  readonly tracing: HostTracing | null;
}

// Makes what a host calls, on a schedule and after a request, to run the jobs that are due.
export const createJobRunner = <E, R>(
  { services, email, payments, tracing }: JobDependencies<E, R>,
  jobs: ReadonlyArray<
    ReadyJob<R | Email | JobStore | JobWake | Orders | OrderStore | Payments | StripeNews>
  >,
): RunJobs<E> => {
  const missing = declaredJobs().difference(new Set(jobs.map(({ job }) => job)));

  if (missing.size > 0) {
    const names = [...missing].map(({ name }) => name).join(", ");

    throw new Error(`Nothing runs these jobs: ${names}. Add them to readyJobs in app/jobs.ts.`);
  }

  const onlyForSales: ReadonlySet<Job> = new Set(saleJobs.map(({ job }) => job));
  const mine = payments === null ? jobs.filter(({ job }) => !onlyForSales.has(job)) : jobs;

  return async (env, budget, ending) => {
    // Now, because the host may not know the trace any more when a step ends.
    const hostTraceId = attempt(() => tracing?.traceId()) ?? null;

    const eventOf = (fields: Readonly<Record<string, FieldValue>>) =>
      createWideEvent({ version: env.VERSION.id, host_trace_id: hostTraceId, ...fields });

    const tell = (end: StepEnd) => {
      const write = end.outcome === "failed" ? emitError : emit;

      write(eventOf(fieldsOf(end)));
    };

    const live = Layer.merge(allServices(env, services(env), { email, payments }), noWake);

    const runtime = ManagedRuntime.make(
      tracing === null ? live : live.pipe(Layer.provideMerge(tracingLayer(tracing))),
    );

    const exit = await runtime.runPromiseExit(
      runDueJobs(mine, {
        ...budget,
        maxRunning: MAX_RUNNING_JOBS,
        closing: ending?.closing,
        tell,
        // One parent for every span of the run, whatever wakes it later.
      }).pipe(Effect.withSpan("run_jobs")),
      { signal: ending?.cut },
    );

    if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
      const defect = Cause.squash(exit.cause);
      const failure = summarizeFailure(defect instanceof Error ? defect : new Error("Unknown"));

      emitError(
        eventOf({
          job_outcome: "run-broke",
          error_name: failure.name,
          error_code: failure.code,
          error_stack: failure.stack,
        }),
      );
    }

    await runtime.dispose();
  };
};
