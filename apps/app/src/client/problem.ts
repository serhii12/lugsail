import type { JSONValue } from "hono/utils/types";

import type { ProblemBody } from "../server/app/problem.ts";
import type { FieldIssue } from "../server/foundation/field-issues.ts";

// The numbers that the text of each code shows.
const LIMITS = {
  required: [],
  unexpected: [],
  invalid: [],
  "too-short": ["min"],
  "too-long": ["max"],
  "too-few": ["min"],
  "too-many": ["max"],
  "too-small": ["min"],
  "too-large": ["max"],
  "out-of-range": ["min", "max"],
} as const satisfies Record<FieldIssue["code"], ReadonlyArray<"min" | "max">>;

interface Issue {
  readonly field: string;
  readonly code: string;
}

// Objects go first, because String() throws on one with its own toString.
const isText = (value: unknown): value is string =>
  Object(value) !== value && String(value) === value;

const isIssue = (issue: unknown): issue is Issue =>
  isText(Object(issue).field) && isText(Object(issue).code);

interface AnyProblem extends Omit<ProblemBody, "errors"> {
  readonly errors: ReadonlyArray<Issue> | null;
}

const isPayment = (payment: ProblemBody["payment"]): boolean => {
  const { pay, id, payAt } = Object(payment);

  return pay === "checkout" && isText(id) && isText(payAt) && /^https?:/u.test(payAt);
};

const isProblem = (data: JSONValue | AnyProblem | undefined): data is AnyProblem => {
  const { type, status, code, errors, traceId } = Object(data);

  return (
    [type, code, traceId].every((text) => isText(text) && text.trim() !== "") &&
    Number.isInteger(status) &&
    (errors === null || (Array.isArray(errors) && errors.every(isIssue)))
  );
};

const isKnownIssue = (issue: Issue | FieldIssue): issue is FieldIssue => {
  const { params } = Object(issue);
  const limits = new Map<string, ReadonlyArray<string>>(Object.entries(LIMITS)).get(issue.code);

  return limits?.every((limit) => Number.isFinite(Object(params)[limit])) === true;
};

// A proxy may answer with anything. Null means that the answer is not ours. A newer server may send
// an issue that this page does not know, and that one is only invalid.
export const readProblem = (data: JSONValue | undefined): ProblemBody | null => {
  if (!isProblem(data)) {
    return null;
  }

  const { type, status, code, errors, payment, traceId }: AnyProblem = data;

  const known = errors?.map((issue): FieldIssue =>
    isKnownIssue(issue) ? issue : { field: issue.field, code: "invalid" },
  );

  return {
    type,
    status,
    code,
    errors: known ?? null,
    payment: isPayment(payment) ? payment : null,
    traceId,
  };
};
