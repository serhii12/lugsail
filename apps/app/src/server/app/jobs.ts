import { Cause, Effect, Exit, Layer, ManagedRuntime } from "effect";

import type { HostEnv } from "../../../hosting/host.ts";
import { MAX_RUNNING_JOBS } from "../../../settings.ts";
import { cleanup } from "../business/cleanup/ready.ts";
import { type Email, emailLayer } from "../business/email/email.ts";
import { sendEmail } from "../business/email/ready.ts";
import {
  type Budget,
  declaredJobs,
  JobWake,
  type ReadyJob,
  runDueJobs,
  type StepEnd,
} from "../business/jobs/jobs.ts";
import type { JobStore } from "../business/jobs/store.ts";
import { summarizeFailure } from "../foundation/failure.ts";
import { attempt } from "../foundation/guard.ts";
import { createWideEvent, emit, type FieldValue } from "../foundation/telemetry.ts";
import { type HostTracing, tracingLayer } from "../foundation/tracing.ts";
import type { EmailFactory, Services } from "./services.ts";

// Every job of the product. The start-up fails when one is missing here.
export const readyJobs: ReadonlyArray<ReadyJob<Services>> = [...Object.values(cleanup), sendEmail];

// Leaves it to the schedule.
export const noWake: Layer.Layer<JobWake> = Layer.succeed(JobWake)({ soon: Effect.void });

// `E` is what this host gives beyond a HostEnv.
export type RunJobs<E = HostEnv> = (
  env: E & HostEnv,
  budget: Pick<Budget, "forMs" | "atOnce" | "atMost">,
) => Promise<void>;

const fieldsOf = (end: StepEnd) => ({
  job_name: end.job,
  job_step: end.step,
  job_ref: end.ref,
  job_tries: end.tries,
  job_outcome: end.outcome,
  job_failed: end.outcome === "failed",
  job_code: end.code,
  error_name: end.error,
  duration_ms: end.durationMs,
});

interface JobDependencies<E, R> {
  readonly services: (env: E & HostEnv) => Layer.Layer<R | JobStore>;
  // Null for an app that sends no mail.
  readonly email: EmailFactory | null;
  readonly tracing: HostTracing | null;
}

// Makes what a host calls, on a schedule and after a request, to run the jobs that are due.
export const createJobRunner = <E, R>(
  { services, email, tracing }: JobDependencies<E, R>,
  jobs: ReadonlyArray<ReadyJob<R | Email | JobStore | JobWake>>,
): RunJobs<E> => {
  const missing = declaredJobs().difference(new Set(jobs.map(({ job }) => job)));

  if (missing.size > 0) {
    const names = [...missing].map(({ name }) => name).join(", ");

    throw new Error(`Nothing runs these jobs: ${names}. Add them to readyJobs in app/jobs.ts.`);
  }

  return async (env, budget) => {
    const log = (fields: Readonly<Record<string, FieldValue>>) =>
      emit(
        createWideEvent({
          version: env.VERSION.id,
          host_trace_id: attempt(() => tracing?.traceId()) ?? null,
          ...fields,
        }),
      );

    const live = Layer.mergeAll(
      services(env),
      email === null ? emailLayer(null) : email(env),
      noWake,
    );

    const runtime = ManagedRuntime.make(
      tracing === null ? live : live.pipe(Layer.provideMerge(tracingLayer(tracing))),
    );

    const exit = await runtime.runPromiseExit(
      runDueJobs(jobs, {
        ...budget,
        maxRunning: MAX_RUNNING_JOBS,
        tell: (end) => log(fieldsOf(end)),
      }),
    );

    if (Exit.isFailure(exit)) {
      const defect = Cause.squash(exit.cause);
      const failure = summarizeFailure(defect instanceof Error ? defect : new Error("Unknown"));

      log({
        job_outcome: "run-broke",
        error_name: failure.name,
        error_code: failure.code,
        error_stack: failure.stack,
      });
    }

    await runtime.dispose();
  };
};
