import { Data } from "effect";

export class StepFailed extends Data.TaggedError("StepFailed")<{
  // "not-here": this runner cannot do the step, and another one may. It uses up no try, and ends the job
  // only at the stop after 23 hours.
  // "on-hold": what the step needs was taken back. The change that did it put the job on hold, and the job
  // goes on when another one lets it. It uses up no try.
  readonly outcome: "retry" | "give-up" | "not-here" | "on-hold";
  readonly code: string;
  // The other service asked to wait this long.
  readonly afterMs?: number | undefined;
}> {}
