import { Effect, Layer } from "effect";

import { Payments } from "../payments.ts";

class PaymentsAreOff extends Error {
  override readonly name = "PaymentsAreOff";
}

export const paymentsOff: Layer.Layer<Payments> = Layer.succeed(Payments)({
  settle: () => Effect.die(new PaymentsAreOff("An action has a price, and payments are off")),
});
