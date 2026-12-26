import { Effect, Schema } from "effect";

import { Card, Title } from "../../client/ui/primitives.tsx";
import { serve } from "../app/door.ts";
import { pagesAt, showPage } from "../app/pages.ts";
import { action, implement, Refused } from "../business/action/action.ts";
import { PublicId } from "../foundation/ids.ts";

const Text = Schema.String.check(Schema.isMaxLength(100));

const actions = {
  showResult: action({
    name: "show_result",
    does: "Show a result that anyone with its ID may see.",
    allowed: "anyone",
    input: Schema.Struct({ id: PublicId }),
    output: Schema.Struct({ title: Text, summary: Text }),
    refuses: ["not-found"],
  }),
};

export const RESULT_ID = "result".padEnd(43, "-");

// One field more than the action gives out.
const ROW = { title: "Ein Baum", summary: "Aus <Papier>", email: "private-column" };

const { showResult } = implement(actions, {
  showResult: (_call, { id }) =>
    id === RESULT_ID ? Effect.succeed(ROW) : Effect.fail(new Refused("not-found")),
});

export const resultPages = pagesAt("/__e2e/r").get(
  "/:id",
  serve(showResult, {
    path: ({ id }) => ({ id }),
    respond: (c, { title, summary }) =>
      showPage(c, {
        name: "result",
        language: "de",
        draw: () => ({
          title,
          description: summary,
          content: (
            <Card>
              <Title>{title}</Title>
              <p>{summary}</p>
            </Card>
          ),
        }),
      }),
  }),
);
