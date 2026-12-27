import { Predicate } from "effect";

import type { MessageTree } from "../../scripts/message-rules.ts";
import type { Action } from "../../src/server/business/action/action.ts";

// The codes of actions that have no plain text. Nobody fills a placeholder in the text of a code.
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
