import { Data } from "effect";

import type { Issue } from "../action.ts";

export class Refused<Code extends string = string> extends Data.TaggedError("Refused") {
  readonly code: Code;
  readonly issues: ReadonlyArray<Issue>;

  constructor(code: Code, issues: ReadonlyArray<Issue> = []) {
    super();
    this.code = code;
    this.issues = issues;
  }
}
