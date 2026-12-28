import { Data } from "effect";

import type { PublicId } from "../../../foundation/ids.ts";
import type { Issue } from "../action.ts";

interface Details {
  readonly issues?: ReadonlyArray<Issue>;
  readonly denied?: boolean;
  readonly retryAfterSeconds?: number | null;
  readonly payFor?: PublicId | null;
  readonly needs?: "read" | "write" | null;
}

export class Refused<Code extends string = string> extends Data.TaggedError("Refused") {
  readonly code: Code;
  readonly issues: ReadonlyArray<Issue>;
  // True when the gate turned the caller away. The log needs it, because a tenant that the caller
  // may not see and one that does not exist have the same code.
  readonly denied: boolean;
  // When the same call may work. Null when waiting does not help.
  readonly retryAfterSeconds: number | null;
  // The open order that the caller asked for, so that a page can say where to pay. The API leaves it out.
  readonly payFor: PublicId | null;
  // The right that the token lacks. Only with insufficient-scope, for the door to name the scope.
  readonly needs: "read" | "write" | null;

  constructor(
    code: Code,
    {
      issues = [],
      denied = false,
      retryAfterSeconds = null,
      payFor = null,
      needs = null,
    }: Details = {},
  ) {
    super();
    this.code = code;
    this.issues = issues;
    this.denied = denied;
    this.retryAfterSeconds = retryAfterSeconds;
    this.payFor = payFor;
    this.needs = needs;
  }
}
