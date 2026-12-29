import type { Effect } from "effect";

import type { SessionStore } from "../src/server/business/auth/auth.ts";
import { endEverySession } from "../src/server/business/auth/operator.ts";
import {
  type FailedJob,
  findFailedJob,
  type NotAgain,
  runJobAgain,
} from "../src/server/business/jobs/operator.ts";
import type { JobStore } from "../src/server/business/jobs/store.ts";
import {
  findOrderForSync,
  type NotSynced,
  type OrderForSync,
  queueOrderSync,
} from "../src/server/business/orders/operator.ts";
import type { OrderStore } from "../src/server/business/orders/store.ts";

export interface Io {
  readonly args: ReadonlyArray<string>;
  readonly ask: (question: string) => Promise<string | undefined>;
}

// 0: done, with one JSON value on stdout. 1: refused or failed. 2: a wrong argument, or nobody
// there to say yes, and nothing changed.
export interface Ended {
  readonly exitCode: 0 | 1 | 2;
  readonly stdout: string;
  readonly stderr: string;
}

type Run = <A>(
  program: Effect.Effect<A, never, SessionStore | JobStore | OrderStore>,
) => Promise<A>;

export type OnDatabase =
  | { readonly ok: true; readonly run: Run }
  // With no secret in it.
  | { readonly ok: false; readonly problem: string };

// The one error whose text is shown, so its sentence holds nothing of the first error.
export class Repairable extends Error {
  override readonly name = "Repairable";
}

const stopped = (exitCode: 1 | 2, why: string): Ended => ({
  exitCode,
  stdout: "",
  stderr: `${why}\n`,
});

const done = (result: Readonly<Record<string, string | number>>, note: string): Ended => ({
  exitCode: 0,
  stdout: `${JSON.stringify(result)}\n`,
  stderr: `${note}\n`,
});

interface Tools {
  readonly run: Run;
  readonly ask: Io["ask"];
  readonly refusal: (question: string) => Promise<Ended | undefined>;
}

interface Command {
  readonly usage: string;
  // The error itself is never shown.
  readonly failed: string;
  readonly act: (tools: Tools) => Promise<Ended>;
}

const NOT_SHOWN = "The error itself is not shown, because it can hold an address or a password.";

const signOutEveryone: Command = {
  usage: "sign-out-everyone [--yes]",

  failed: `It did not finish. The database refused, or did not answer. Sign-ins or a part of the sessions can be gone already. Run it again. ${NOT_SHOWN}`,

  act: async ({ run, refusal }) => {
    const refused = await refusal(
      [
        "This signs out everyone, in every browser. It also clears the sign-ins that wait.",
        "A sign-in that is already on its way back from the provider can still finish.",
        "Do it after the new secrets are live.",
        "Shall it happen in production?",
      ].join("\n"),
    );

    return (
      refused ??
      done(
        { ...(await run(endEverySession)), accessTokens: "valid-until-they-expire" },
        "Access tokens of agents still work until they expire. End those at the sign-in provider.",
      )
    );
  },
};

const WHY_NOT: Readonly<Record<NotAgain["outcome"], string>> = {
  "not-found":
    "No job has this ID. Give the whole ID, and not only its start. A job is removed 30 days after it ended.",
  "not-failed":
    "Only a failed job can run again. This one waits, runs or is done, it changed while you looked at it, or its order is not paid.",
  "on-hold":
    "This job is on hold, because its order is refunded or in dispute. Do not work around it.",
};

const timeOf = (milliseconds: number | null): string =>
  milliseconds === null ? "not known" : new Date(milliseconds).toISOString();

const aboutJob = ({ ref, name, step, failedAt, firstTriedAt, window }: FailedJob): string =>
  [
    `Job ${ref}, ${name}. It is not on hold.`,
    `It failed at the step ${step}, at ${timeOf(failedAt)}.`,
    `The first try of that step was at ${timeOf(firstTriedAt)}.`,
    ...(window === "new"
      ? [
          "The step starts new. A mail of it can go out twice, because Resend forgets the key of a mail after a day.",
          "Look in Resend first, by address, subject and time.",
        ]
      : []),
    "Shall it run again in production, from that step on?",
  ].join("\n");

const runFailedJobAgain: Command = {
  usage: "run-job-again [--yes], with the job ID on stdin and never in an argument",

  failed: `It did not finish. The database refused, or did not answer. The job may run again already. Run the command again: it never starts a job that is not failed. ${NOT_SHOWN}`,

  act: async ({ run, ask, refusal }) => {
    const id = await ask("The whole ID of the failed job: ");

    if (id === undefined) {
      return stopped(2, "\nNo job ID came on stdin, so nothing changed.");
    }

    // Two short looks at the database, so no connection waits for the person.
    const found = await run(findFailedJob(id.trim()));

    if (found.outcome !== "failed") {
      return stopped(1, `Nothing changed. ${WHY_NOT[found.outcome]}`);
    }

    const refused = await refusal(aboutJob(found));

    if (refused !== undefined) {
      return refused;
    }

    const ended = await run(runJobAgain(found));

    return ended.outcome === "started"
      ? done(
          { ref: ended.ref, window: ended.window },
          "The job waits now, and the app takes it with its next run of jobs.",
        )
      : // Not every database does it in one step, so its failed step can be reset already.
        stopped(1, `This command did not queue the job. ${WHY_NOT[ended.outcome]}`);
  },
};

const WHY_NO_SYNC: Readonly<Record<NotSynced["outcome"], string>> = {
  "not-found": "No order has this ID. Give the whole ID, and not only its start.",
  "no-session":
    "This order is open and has no Checkout session, so there is nothing to ask Stripe about.",
};

const aboutOrder = ({ ref, status }: OrderForSync): string =>
  [
    `Order ${ref}. The app has it as ${status}. It has a Checkout session.`,
    "The app then asks Stripe about it, and saves what Stripe says now.",
    "That can open or close the order, and start or hold its job.",
    "Shall it happen in production?",
  ].join("\n");

const syncOrder: Command = {
  usage: "sync-order [--yes], with the order ID on stdin and never in an argument",

  failed: `It did not finish. The database refused, or did not answer. The order can be in line for Stripe already. Run the command again: it adds no second job while one waits or runs. ${NOT_SHOWN}`,

  act: async ({ run, ask, refusal }) => {
    const id = await ask("The whole ID of the order: ");

    if (id === undefined || id.trim() === "") {
      const lineBreak = id === undefined ? "\n" : "";

      return stopped(2, `${lineBreak}No order ID came on stdin, so nothing changed.`);
    }

    const found = await run(findOrderForSync(id.trim()));

    if (found.outcome !== "found") {
      return stopped(1, `Nothing changed. ${WHY_NO_SYNC[found.outcome]}`);
    }

    const refused = await refusal(aboutOrder(found));

    if (refused !== undefined) {
      return refused;
    }

    const ended = await run(queueOrderSync(found));

    if (ended.outcome === "queued") {
      return done(
        { ref: ended.ref, was: found.status },
        "The job waits now, and the app asks Stripe with its next run of jobs.",
      );
    }

    return stopped(
      1,
      `Nothing changed. ${
        ended.outcome === "already-queued"
          ? "A job of an earlier command still waits or runs for this order."
          : WHY_NO_SYNC[ended.outcome]
      }`,
    );
  },
};

const COMMANDS: ReadonlyMap<string, Command> = new Map([
  ["sign-out-everyone", signOutEveryone],
  ["run-job-again", runFailedJobAgain],
  ["sync-order", syncOrder],
]);

const usageOf = (command: Command | undefined): string =>
  `Use: ${(command === undefined ? [...COMMANDS.values()] : [command])
    .map(({ usage }) => usage)
    .join("\n or: ")}`;

// Never shows the text of an error, except of a Repairable.
export const operate = async ({ args, ask }: Io, onDatabase: OnDatabase): Promise<Ended> => {
  const [name = "", ...flags] = args;
  const command = COMMANDS.get(name);

  if (command === undefined || flags.some((flag) => flag !== "--yes")) {
    return stopped(2, usageOf(command));
  }

  if (!onDatabase.ok) {
    return stopped(1, onDatabase.problem);
  }

  const refusal: Tools["refusal"] = async (question) => {
    const answer = flags.includes("--yes") ? "yes" : await ask(`${question} Type yes: `);

    if (answer === undefined) {
      return stopped(
        2,
        "\nNobody answered, so nothing changed. Add --yes to run without a question.",
      );
    }

    return answer.trim() === "yes" ? undefined : stopped(1, "Nothing changed.");
  };

  try {
    return await command.act({ run: onDatabase.run, ask, refusal });
  } catch (error) {
    return stopped(
      1,
      error instanceof Repairable ? `${command.failed}\n${error.message}` : command.failed,
    );
  }
};
