import { Data } from "effect";

import type { Issue } from "../action.ts";

export class Refused<Code extends string = string> extends Data.TaggedError("Refused") {
  readonly code: Code;
  readonly issues: ReadonlyArray<Issue>;
  // True when the gate turned the caller away. The log needs it, because a tenant that the caller
  // may not see and one that does not exist have the same code.
  readonly denied: boolean;

  constructor(code: Code, issues: ReadonlyArray<Issue> = [], denied = false) {
    super();
    this.code = code;
    this.issues = issues;
    this.denied = denied;
  }
}
