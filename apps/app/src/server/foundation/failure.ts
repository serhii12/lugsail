// Describes an error for the log without its message, because a message can hold a secret.

import { Predicate } from "effect";

export interface FailureSummary {
  readonly name: string;
  readonly code: string | null;
  // Function names and code positions, innermost first.
  readonly stack: string | null;
}

const MAX_CAUSES = 5;
const MAX_FRAMES = 8;

const SAFE_NAME = /^[\w$./-]{1,64}$/u;

// A SQLSTATE such as 08006, or a constant such as ECONNREFUSED.
const SAFE_CODE = /^[A-Z0-9_]{2,40}$/u;
const FRAME = /^\s+at (?:[\w$.<>[\] ]+ \()?[^\s()]+:\d+:\d+\)?$/u;

const causesOf = (error: Error): ReadonlyArray<Error> => {
  const chain = [error];

  for (let next = error.cause; next instanceof Error && chain.length < MAX_CAUSES;) {
    chain.push(next);
    next = next.cause;
  }

  return chain;
};

const codeOf = (error: Error): string | null =>
  Predicate.hasProperty(error, "code") &&
  Predicate.isString(error.code) &&
  SAFE_CODE.test(error.code)
    ? error.code
    : null;

// A message can hold a line that looks like a frame, so everything up to its end is cut first.
const framesOf = (error: Error): string | null => {
  const stack = error.stack ?? "";
  const start = stack.indexOf(error.message);

  if (start === -1) {
    return null;
  }

  const frames = stack
    .slice(start + error.message.length)
    .split("\n")
    .filter((line) => FRAME.test(line))
    .slice(0, MAX_FRAMES)
    .map((line) => line.trim());

  return frames.length === 0 ? null : frames.join("\n");
};

// Leaves the stack alone, because reading it can run code of the error, which can throw.
export const classifyFailure = (error: Error): Omit<FailureSummary, "stack"> => ({
  name: SAFE_NAME.test(error.name) ? error.name : "Error",
  code:
    causesOf(error)
      .map(codeOf)
      .find((code) => code !== null) ?? null,
});

export const summarizeFailure = (error: Error): FailureSummary => ({
  ...classifyFailure(error),
  stack: framesOf(error),
});
