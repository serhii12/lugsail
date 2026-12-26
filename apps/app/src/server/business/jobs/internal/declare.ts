import { Result, Schema } from "effect";

import { newPublicId } from "../../../foundation/ids.ts";
import type { Job } from "../jobs.ts";
import type { NewJob } from "../store.ts";

const NAME = /^[a-z]+(?:_[a-z0-9]+)+$/u;

// Never a number: an object lists those first, whatever the order in the code.
const STEP_NAME = /^[a-z]+(?:_[a-z0-9]+)*$/u;
const SENTENCE = /^(?=.{1,200}$)(?!.*[.!?]\s).*[^\s.!?]\.$/u;
const MAX_NAME = 64;
const MAX_TIMEOUT_MS = 10 * 60_000;

const declared = new Map<string, Job>();

// A type parameter turns off the compiler's check for unknown properties. This puts it back.
export type OnlyKnown<J> = { readonly [K in Exclude<keyof J, keyof Job>]: never };

const isName = (pattern: RegExp, name: string): boolean =>
  pattern.test(name) && name.length <= MAX_NAME;

const isLimit = (timeoutMs: number): boolean =>
  Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TIMEOUT_MS;

const startsItself = ({ everyMinutes, input }: Job): boolean =>
  Number.isInteger(everyMinutes) &&
  (everyMinutes ?? 0) > 0 &&
  Result.isSuccess(Schema.decodeUnknownResult(input)({}));

const problemsOf = ({ name, does, steps, ...rest }: Job): ReadonlyArray<string> => {
  const badNames = Object.keys(steps).filter((step) => !isName(STEP_NAME, step));

  const badLimits = Object.entries(steps).flatMap(([step, { timeoutMs }]) =>
    isLimit(timeoutMs) ? [] : [step],
  );

  return [
    // Only the dev server has `hot`, and it runs an edited file again.
    ...(declared.has(name) && import.meta.hot === undefined ? ["the name is taken."] : []),
    ...(isName(NAME, name) ? [] : ["name must be verb_noun, such as make_report."]),
    ...(SENTENCE.test(does) ? [] : ["does must be one sentence, at most 200 characters."]),
    ...(Object.keys(steps).length > 0 ? [] : ["it needs at least one step."]),
    ...(rest.everyMinutes === undefined || startsItself({ name, does, steps, ...rest })
      ? []
      : ["everyMinutes needs a whole number and an input that may be empty, such as noInput."]),
    ...badNames.map((step) => `the step ${step} must be a word, such as ask_ai.`),
    ...badLimits.map((step) => `timeoutMs of ${step} must be from 1 to ${MAX_TIMEOUT_MS}.`),
  ];
};

export const declareJob = <J extends Job>(job: J): J => {
  const problems = problemsOf(job);

  if (problems.length > 0) {
    throw new Error(problems.map((problem) => `${job.name}: ${problem}`).join("\n"));
  }

  declared.set(job.name, job);

  return job;
};

export const declaredJobs = (): ReadonlySet<Job> => new Set(declared.values());

export const addable = (
  { name, input: schema, steps }: Job,
  input: Job["input"]["Type"],
  { cause, now }: { readonly cause: string; readonly now: number },
): NewJob => ({
  id: newPublicId(),
  name,
  cause,
  input: JSON.stringify(Schema.encodeUnknownSync(schema)(input)),
  steps: Object.entries(steps).map(([step, { timeoutMs }]) => ({ name: step, timeoutMs })),
  now,
});
