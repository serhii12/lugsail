// What every order store does the same. Apart from moves.ts, which only an app with payments carries.
import { Effect, Option } from "effect";

import { OrderKeyReused } from "../../payments/payments.ts";
import type { NewOrder, SavedOrder } from "../orders.ts";

// The session that an order holds after `attach`.
export const sessionOf = (
  found: Option.Option<Pick<SavedOrder, "checkoutSessionId">>,
): Effect.Effect<string> =>
  Option.isSome(found) && found.value.checkoutSessionId !== null
    ? Effect.succeed(found.value.checkoutSessionId)
    : Effect.die(new Error("There is no such order"));

// The order that a key already has. Refuses when that one is for something else.
export const sameOrder = (
  found: Option.Option<SavedOrder>,
  { action, input }: Pick<NewOrder, "action" | "input">,
): Effect.Effect<SavedOrder, OrderKeyReused> =>
  Option.isSome(found) && found.value.action === action && found.value.input === input
    ? Effect.succeed(found.value)
    : Effect.fail(new OrderKeyReused());
