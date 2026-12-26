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

const isText = (value: unknown): value is string => String(value) === value && value !== "";

const isKnownIssue = (issue: JSONValue | FieldIssue): issue is FieldIssue => {
  const { code, params } = Object(issue);
  const limits = new Map(Object.entries(LIMITS)).get(code);

  return limits?.every((limit) => Number.isFinite(Object(params)[limit])) === true;
};

const readIssue = (issue: JSONValue): FieldIssue =>
  isKnownIssue(issue) ? issue : { field: String(Object(issue).field ?? ""), code: "invalid" };

// A proxy or a newer server may answer with anything. Null means that the answer is not ours.
export const readProblem = (data: JSONValue | undefined): ProblemBody | null => {
  const { type, status, code, errors, traceId } = Object(data);

  if (!isText(code) || !isText(traceId)) {
    return null;
  }

  return {
    type: String(type),
    status: Number(status),
    code,
    errors: Array.isArray(errors) ? errors.map(readIssue) : null,
    traceId,
  };
};
