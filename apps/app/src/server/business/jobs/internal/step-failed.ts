import { Data } from "effect";

export class StepFailed extends Data.TaggedError("StepFailed")<{
  // "not-here": this runner cannot do the step, and another one may.
  readonly outcome: "retry" | "give-up" | "not-here";
  readonly code: string;
  // The other service asked to wait this long.
  readonly afterMs?: number | undefined;
}> {}
