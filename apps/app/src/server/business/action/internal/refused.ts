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
  // For the log: a tenant that the caller may not see and one that does not exist have the same
  // code.
  readonly denied: boolean;
  // Null when waiting does not help.
  readonly retryAfterSeconds: number | null;
  // The API leaves it out. Only a page says where to pay.
  readonly payFor: PublicId | null;
  // Only with insufficient-scope.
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
