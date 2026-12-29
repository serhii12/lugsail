import { Effect, Option } from "effect";

import { OrderKeyReused } from "../../payments/payments.ts";
import type { NewOrder, SavedOrder } from "../store.ts";

// Apart from moves.ts, which only an app with payments carries.
export const sessionOf = (
  found: Option.Option<Pick<SavedOrder, "checkoutSessionId">>,
): Effect.Effect<string> =>
  Option.isSome(found) && found.value.checkoutSessionId !== null
    ? Effect.succeed(found.value.checkoutSessionId)
    : Effect.die(new Error("There is no such order"));

// Refuses when the order is for something else.
export const sameOrder = (
  found: Option.Option<SavedOrder>,
  { action, input }: Pick<NewOrder, "action" | "input">,
): Effect.Effect<SavedOrder, OrderKeyReused> =>
  Option.isSome(found) && found.value.action === action && found.value.input === input
    ? Effect.succeed(found.value)
    : Effect.fail(new OrderKeyReused());

export const MAX_UNSETTLED = 100;

export const MAX_LINKS = 50;

export const MAX_ADDRESSES = 5;

export const TURN_MS = 5_000;
