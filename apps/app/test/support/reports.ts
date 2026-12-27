// A small product that exists only in tests: a report that takes minutes to make.
import { Context, Effect, Layer, Schema } from "effect";

import { action, implement } from "../../src/server/business/action/action.ts";
import {
  insertJob,
  type JobRows,
  memoryJobStore,
} from "../../src/server/business/jobs/internal/stores/memory.ts";
import {
  implementJob,
  job,
  JobWake,
  newJob,
  type StepFailed,
} from "../../src/server/business/jobs/jobs.ts";
import { type JobStore, type NewJob } from "../../src/server/business/jobs/store.ts";
import { newPublicId, PublicId } from "../../src/server/foundation/ids.ts";

const Topic = Schema.String.check(Schema.isMaxLength(20));

export const Report = Schema.Struct({ id: PublicId, topic: Topic, body: Schema.NullOr(Topic) });

export type Report = typeof Report.Type;

const actions = {
  orderReport: action({
    name: "order_report",
    does: "Ask for a report about a topic.",
    allowed: "anyone",
    input: Schema.Struct({ topic: Topic }),
    output: Schema.Struct({ id: PublicId, jobId: PublicId }),
    refuses: [],
  }),
};

export const makeReport = job({
  name: "make_report",
  does: "Make a report about a topic and keep it.",
  input: Schema.Struct({ reportId: PublicId, topic: Topic }),
  steps: {
    work_out: { output: Schema.Struct({ visits: Schema.Int }), timeoutMs: 1_000 },
    ask_ai: { output: Schema.String, timeoutMs: 120_000 },
    save: { output: Schema.Null, timeoutMs: 1_000 },
  },
});

export interface ReportStoreContract {
  // Lists the topic last. Refuses a report about nothing, after the jobs were added.
  readonly order: (report: Report, jobs: ReadonlyArray<NewJob>) => Effect.Effect<void>;
  readonly save: (id: PublicId, body: string) => Effect.Effect<void>;
  readonly find: (id: PublicId) => Effect.Effect<Report | null>;
  readonly isListed: (topic: string) => Effect.Effect<boolean>;
}

export class ReportStore extends Context.Service<ReportStore, ReportStoreContract>()(
  "ReportStore",
) {}

export interface AskedAi {
  readonly prompt: string;
  readonly key: string;
  readonly signal: AbortSignal;
}

export class Ai extends Context.Service<
  Ai,
  { readonly ask: (asked: AskedAi) => Effect.Effect<string, StepFailed> }
>()("Ai") {}

export const { orderReport } = implement(actions, {
  orderReport: (_call, { topic }) =>
    Effect.gen(function* () {
      const store = yield* ReportStore;
      const id = newPublicId();
      const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      const added = newJob(makeReport, { reportId: id, topic }, { cause: id, now });

      yield* store.order({ id, topic, body: null }, [added]);
      yield* JobWake.use((wake) => wake.soon);

      return { id, jobId: added.id };
    }),
});

export const reportJob = implementJob(makeReport, {
  work_out: ({ input }) => Effect.succeed({ visits: input.topic.length }),
  ask_ai: ({ made, key, signal }) =>
    Ai.use((ai) => ai.ask({ prompt: `${made("work_out").visits} visits`, key, signal })),
  save: ({ input, made }) =>
    ReportStore.use((store) => store.save(input.reportId, made("ask_ai"))).pipe(Effect.as(null)),
});

export const memoryReports = (): Layer.Layer<JobStore | ReportStore> => {
  const reports = new Map<PublicId, Report>();
  const jobs: JobRows = new Map();
  const topics = new Set<string>();

  return Layer.merge(
    memoryJobStore(jobs),
    Layer.succeed(ReportStore)({
      order: (report, added) =>
        Effect.sync(() => {
          if (report.topic === "nothing") {
            throw new Error("No such topic");
          }

          if (![...reports.values()].some(({ topic }) => topic === report.topic)) {
            reports.set(report.id, report);
          }

          if (reports.has(report.id)) {
            for (const each of added) {
              insertJob(jobs, each);
            }
          }

          topics.add(report.topic);
        }),
      save: (id, body) =>
        Effect.sync(() => {
          const report = reports.get(id);

          if (report !== undefined) {
            reports.set(id, { ...report, body });
          }
        }),
      find: (id) => Effect.sync(() => reports.get(id) ?? null),
      isListed: (topic) => Effect.sync(() => topics.has(topic)),
    }),
  );
};
