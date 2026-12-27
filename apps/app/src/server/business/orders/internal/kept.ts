// What every order store does the same. Apart from moves.ts, which only an app with payments carries.
import { Effect, Option } from "effect";

import { OrderKeyReused } from "../../payments/payments.ts";
import type { NewOrder, SavedOrder } from "../store.ts";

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

// How many open orders one run of the repair asks about.
export const MAX_UNSETTLED = 100;

export const MAX_LINKS = 50;

// Spellings of one address that get a mail of their own.
export const MAX_ADDRESSES = 5;

// How long an answer of Stripe about an open order counts.
export const TURN_MS = 5_000;
