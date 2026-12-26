import { useMessages, useTranslations } from "use-intl";

import type { ProblemBody, ProblemCode } from "../server/app/problem.ts";
import type { FieldIssue } from "../server/foundation/field-issues.ts";
import { useFormat } from "./language.ts";

// The text for a failed request. A server that is newer than this page may send a code that the
// page does not know, and then the text is a general one.
export const useProblemText = () => {
  const t = useTranslations("problem");
  const texts = useMessages().problem;
  const isKnown = (code: string): code is ProblemCode => Object.hasOwn(texts, code);

  return (problem: ProblemBody | null): string =>
    problem !== null && isKnown(problem.code) ? t(problem.code) : t("unknown");
};

export const useFieldErrorText = () => {
  const t = useTranslations("field");
  const format = useFormat();

  return (issue: FieldIssue): string => {
    switch (issue.code) {
      case "too-short":
      case "too-few":
        return t(issue.code, { min: issue.params.min });
      case "too-long":
      case "too-many":
        return t(issue.code, { max: issue.params.max });
      case "too-small":
        return t(issue.code, { min: format.number(issue.params.min) });
      case "too-large":
        return t(issue.code, { max: format.number(issue.params.max) });
      case "out-of-range":
        return t(issue.code, {
          min: format.number(issue.params.min),
          max: format.number(issue.params.max),
        });
      default:
        return t.has(issue.code) ? t(issue.code) : t("unknown");
    }
  };
};
