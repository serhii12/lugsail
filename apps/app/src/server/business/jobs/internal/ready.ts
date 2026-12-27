import { Effect, Option } from "effect";

import { implement, Refused } from "../../action/action.ts";
import { actions } from "../jobs.ts";
import { JobStore } from "../store.ts";

export const jobActions = implement(actions, {
  readJob: (_call, { id }) =>
    JobStore.use((store) => store.find(id)).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new Refused("not-found")),
          onSome: Effect.succeed,
        }),
      ),
    ),
});
