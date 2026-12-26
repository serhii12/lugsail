import { Data } from "effect";

export class StepFailed extends Data.TaggedError("StepFailed")<{
  // "not-here": this runner cannot do the step, and another one may. It uses up no try, and ends the job
  // only at the stop after 23 hours.
  readonly outcome: "retry" | "give-up" | "not-here";
  readonly code: string;
  // The other service asked to wait this long.
  readonly afterMs?: number | undefined;
}> {}
