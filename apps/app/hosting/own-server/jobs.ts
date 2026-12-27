// Runs the jobs that are due in this process: every minute, and at once after a change. Each run takes
// its jobs from the database, so two servers that run in a deploy never do the same step.
import type { RunJobs } from "../../src/server/app/jobs.ts";
import type { OwnServerEnv } from "./env.ts";

const EVERY_MS = 60_000;

// A step may take 10 minutes, and a little more when it starts late.
const FOR_MS = 13 * 60_000;

// Runs may overlap, so a slow step keeps no other job waiting for more than a minute.
const TICK = { forMs: FOR_MS, atOnce: 3, atMost: 100 };

const KICK = { forMs: FOR_MS, atOnce: 1, atMost: 20 };

// Each run needs a connection now and then, and requests need the same pool.
const MAX_KICKS = 5;

interface Parts {
  readonly run: RunJobs<OwnServerEnv>;
  readonly env: OwnServerEnv;
  // Gives a run a trace of its own.
  readonly inTrace: (work: () => Promise<void>) => Promise<void>;
}

export const serverJobs = ({ run, env, inTrace }: Parts) => {
  const [closing, cut] = [new AbortController(), new AbortController()];
  const runs = new Set<Promise<void>>();
  let timer: NodeJS.Timeout | undefined;
  let kicks = 0;
  let isAskedAgain = false;

  const start = async (budget: typeof TICK): Promise<void> => {
    // The run logs what breaks in it. Anything else must not end the process.
    const ended = inTrace(() =>
      run(env, budget, { closing: closing.signal, cut: cut.signal }),
    ).catch(() => undefined);

    runs.add(ended);
    await ended;
    runs.delete(ended);
  };

  const wake = async (): Promise<void> => {
    if (closing.signal.aborted) {
      return;
    }

    if (kicks >= MAX_KICKS) {
      isAskedAgain = true;

      return;
    }

    kicks += 1;
    await start(KICK);
    kicks -= 1;

    // A run that was about to end may have missed the change.
    if (isAskedAgain) {
      isAskedAgain = false;
      await wake();
    }
  };

  const finish = async (): Promise<void> => {
    closing.abort();
    clearInterval(timer);
    await Promise.all(runs);
  };

  return {
    start: (): void => {
      void start(TICK);
      timer = setInterval(() => void start(TICK), EVERY_MS);
    },
    wake: (): void => void wake(),
    // Starts no other step, and waits for those that run.
    finish,
    // Gives back the steps that still run. Before the database closes.
    close: (): Promise<void> => {
      cut.abort();

      return finish();
    },
  };
};
