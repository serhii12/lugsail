import { Effect, Option } from "effect";

import { implement, Refused } from "../../action/action.ts";
import { actions, Orders } from "../orders.ts";

export const orders = implement(actions, {
  readOrder: (_call, { id }) =>
    Orders.use((service) => service.read(id)).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new Refused("not-found")),
          onSome: Effect.succeed,
        }),
      ),
    ),
});
