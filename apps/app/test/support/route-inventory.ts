import { Predicate } from "effect";

import type { MessageTree } from "../../scripts/message-rules.ts";
import type { Action } from "../../src/server/business/action/action.ts";

export const codesWithoutText = (
  actions: Iterable<Pick<Action, "refuses">>,
  texts: MessageTree,
): ReadonlyArray<string> =>
  [...actions]
    .flatMap(({ refuses }) => refuses)
    .filter((code) => {
      const text = Object.hasOwn(texts, code) ? texts[code] : undefined;

      return !Predicate.isString(text) || /[{}]/u.test(text);
    });
