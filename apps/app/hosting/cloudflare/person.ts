import { askPerson } from "../ask.ts";
import type { Values } from "../deploy.ts";
import { isPipeline } from "./cf.ts";
import { GH_SECRETS } from "./github.ts";
import { hidden } from "./hide.ts";
import { Stop } from "./stop.ts";

// What the commands share that only a person runs, on their own machine, and that write to GitHub.

export interface Io {
  readonly args: ReadonlyArray<string>;
  readonly env: Values;
  // One line from the person. Undefined when nobody is there.
  readonly ask: (question: string) => Promise<string | undefined>;
  // A line for the person, with no secret in it.
  readonly tell: (line: string) => void;
}

// Exit 0: done, with one JSON value on stdout. 1: refused or failed. 2: a wrong argument, or nobody there to
// say yes, and nothing changed.
export interface Ended {
  readonly exitCode: 0 | 1 | 2;
  readonly stdout: string;
}

export const ended = (exitCode: 1 | 2): Ended => ({ exitCode, stdout: "" });

// Undefined when the person said yes.
export const refusal = async (
  { args, ask, tell }: Io,
  question: string,
): Promise<Ended | undefined> => {
  const answer = args.includes("--yes") ? "yes" : await ask(question);

  if (answer === undefined) {
    tell("\nNobody answered, so nothing changed. Add --yes to run without a question.");

    return ended(2);
  }

  if (answer.trim() !== "yes") {
    tell("Nothing changed.");

    return ended(1);
  }

  return undefined;
};

interface PersonCommand {
  // As the person types it.
  readonly name: string;
  // The variables that hold a secret of it. The login of `gh` always counts.
  readonly secrets: ReadonlyArray<string>;
  // Why a pipeline may not run it.
  readonly notInPipeline: string;
}

// Runs `act` for a person alone. Every line that it tells has no secret in it.
export const runForPerson = async (
  io: Io,
  { name, secrets, notInPipeline }: PersonCommand,
  act: (io: Io) => Promise<Ended>,
): Promise<Ended> => {
  const tell = (line: string): void => {
    io.tell(hidden(line, [...secrets, ...GH_SECRETS], io.env));
  };

  if (io.args.some((arg) => arg !== "--yes")) {
    tell(`Use: ${name} [--yes]`);

    return ended(2);
  }

  if (isPipeline(io.env)) {
    tell(`Only a person runs this, on their own machine. ${notInPipeline}`);

    return ended(1);
  }

  return act({ ...io, tell }).catch((error: Error) => {
    tell(
      error instanceof Stop
        ? error.message
        : "It broke off. The error itself is not shown, because it can hold a secret.",
    );

    return ended(1);
  });
};

// Starts a command at the terminal. Only its result goes to stdout.
export const startAtTerminal = async (command: (io: Io) => Promise<Ended>): Promise<void> => {
  const { exitCode, stdout } = await command({
    args: process.argv.slice(2),
    env: process.env,
    ask: (question) => askPerson(question, process.stderr),
    tell: (line) => {
      process.stderr.write(`${line}\n`);
    },
  });

  process.stdout.write(stdout);

  process.exitCode = exitCode;
};
