import { Data } from "effect";

export class StepFailed extends Data.TaggedError("StepFailed")<{
  // "not-here": another runner may do the step. It ends the job only at the stop after 23 hours.
  // "on-hold": what the step needs was taken back. Neither uses up a try.
  readonly outcome: "retry" | "give-up" | "not-here" | "on-hold";
  readonly code: string;
  readonly afterMs?: number | undefined;
}> {}
