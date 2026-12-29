import { askPerson } from "../ask.ts";
import type { Values } from "../deploy.ts";
import { isPipeline } from "./cf.ts";
import { GH_SECRETS } from "./github.ts";
import { hidden } from "./hide.ts";
import { Stop } from "./stop.ts";

export interface Io {
  readonly args: ReadonlyArray<string>;
  readonly env: Values;
  readonly ask: (question: string) => Promise<string | undefined>;
  // With no secret in it.
  readonly tell: (line: string) => void;
}

// 0: done, with one JSON value on stdout. 1: refused or failed. 2: a wrong argument, or nobody
// there to say yes, and nothing changed.
export interface Ended {
  readonly exitCode: 0 | 1 | 2;
  readonly stdout: string;
}

export const ended = (exitCode: 1 | 2): Ended => ({ exitCode, stdout: "" });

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
  readonly name: string;
  // The login of `gh` always counts.
  readonly secrets: ReadonlyArray<string>;
  readonly notInPipeline: string;
  // For a workflow of GitHub that a person started by hand.
  readonly runsWhenDispatched?: boolean;
}

const isDispatched = (env: Values): boolean =>
  env["GITHUB_ACTIONS"] === "true" && env["GITHUB_EVENT_NAME"] === "workflow_dispatch";

// Every line that it tells has no secret in it.
export const runForPerson = async (
  io: Io,
  { name, secrets, notInPipeline, runsWhenDispatched = false }: PersonCommand,
  act: (io: Io) => Promise<Ended>,
): Promise<Ended> => {
  const tell = (line: string): void => {
    io.tell(hidden(line, [...secrets, ...GH_SECRETS], io.env));
  };

  if (io.args.some((arg) => arg !== "--yes")) {
    tell(`Use: ${name} [--yes]`);

    return ended(2);
  }

  if (isPipeline(io.env) && !(runsWhenDispatched && isDispatched(io.env))) {
    tell(`Only a person runs this, on their own machine. ${notInPipeline}`);

    return ended(1);
  }

  if (isPipeline(io.env) && !io.args.includes("--yes")) {
    tell("Nobody can answer here, so nothing changed. Add --yes to run without a question.");

    return ended(2);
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
