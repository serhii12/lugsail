// The commands for the person who runs the app, the same on every host. Each host only says how to ask
// the person and how to reach the database.
import type { Effect } from "effect";

import type { SessionStore } from "../src/server/business/auth/auth.ts";
import { endEverySession } from "../src/server/business/auth/operator.ts";

export interface Io {
  // The command, and then its flags.
  readonly args: ReadonlyArray<string>;
  // One line from the person. Undefined when nobody is there.
  readonly ask: (question: string) => Promise<string | undefined>;
}

// Exit 0: done, with one JSON value on stdout. 1: refused or failed. 2: a wrong argument, or nobody there
// to say yes, and nothing changed.
export interface Ended {
  readonly exitCode: 0 | 1 | 2;
  readonly stdout: string;
  readonly stderr: string;
}

export type OnDatabase =
  // Runs a program on the stores of the production database.
  | {
      readonly ok: true;
      readonly run: <A>(program: Effect.Effect<A, never, SessionStore>) => Promise<A>;
    }
  // Why this command cannot reach it, in one plain sentence with no secret.
  | { readonly ok: false; readonly problem: string };

const USAGE = "Use: sign-out-everyone [--yes]";

const QUESTION = [
  "This signs out everyone, in every browser. It also clears the sign-ins that wait.",
  "A sign-in that is already on its way back from the provider can still finish.",
  "Do it after the new secrets are live.",
  "Shall it happen in production? Type yes: ",
].join("\n");

const TOKENS_STAY =
  "Access tokens of agents still work until they expire. End those at the sign-in provider.";

const FAILED =
  "It did not finish. The database refused, or did not answer. Sign-ins or a part of the sessions can be gone already. Run it again. The error itself is not shown, because it can hold an address or a password.";

const stopped = (exitCode: 1 | 2, why: string): Ended => ({
  exitCode,
  stdout: "",
  stderr: `${why}\n`,
});

// Never shows the text of an error.
export const operate = async ({ args, ask }: Io, onDatabase: OnDatabase): Promise<Ended> => {
  const [command, ...flags] = args;

  if (command !== "sign-out-everyone" || flags.some((flag) => flag !== "--yes")) {
    return stopped(2, USAGE);
  }

  if (!onDatabase.ok) {
    return stopped(1, onDatabase.problem);
  }

  const answer = flags.includes("--yes") ? "yes" : await ask(QUESTION);

  if (answer === undefined) {
    return stopped(
      2,
      "\nNobody answered, so nothing changed. Add --yes to run without a question.",
    );
  }

  if (answer.trim() !== "yes") {
    return stopped(1, "Nothing changed.");
  }

  try {
    const done = await onDatabase.run(endEverySession);

    return {
      exitCode: 0,
      stdout: `${JSON.stringify({ ...done, accessTokens: "valid-until-they-expire" })}\n`,
      stderr: `${TOKENS_STAY}\n`,
    };
  } catch {
    return stopped(1, FAILED);
  }
};
