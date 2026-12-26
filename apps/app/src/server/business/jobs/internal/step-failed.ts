import { Data } from "effect";

export class StepFailed extends Data.TaggedError("StepFailed")<{
  readonly outcome: "retry" | "give-up";
  readonly code: string;
  // The other service asked to wait this long.
  readonly afterMs?: number | undefined;
}> {}
