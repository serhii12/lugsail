import { Effect, type Exit, Schema } from "effect";

import type { IdempotencyStore } from "../../idempotency/idempotency.ts";
import type { JobWake } from "../../jobs/jobs.ts";
import { type PaymentRequired, Payments, type Price } from "../../payments/payments.ts";
import type { Action, Call, GateCode } from "../action.ts";
import { admit, type Admitted, type CallerFor, checkBots } from "./gate.ts";
import { once } from "./once.ts";
import { Refused } from "./refused.ts";
import { checkRules } from "./rules.ts";
import { traced } from "./traced.ts";

type Actions = Readonly<Record<string, Action>>;

interface Admission<A extends Action> {
  readonly caller: CallerFor<A["allowed"]>;
  // Never null for a `once` action. Its store must save it, as `once` in action.ts says.
  readonly idempotencyKey: A extends { readonly once: true } ? string : string | null;
}

type Run<A extends Action, R> = (
  call: Admission<A>,
  input: A["input"]["Type"],
) => Effect.Effect<A["output"]["Type"], Refused<A["refuses"][number]>, R>;

interface Priced {
  readonly price: Price;
}

// Only an action that may have a price can fail with this. `name` is here because TypeScript matches
// nothing against a type with only optional fields.
export type Unpaid<A extends Action> = A extends {
  readonly name: string;
  readonly price?: never;
}
  ? never
  : PaymentRequired;

export type Runs<As extends Actions> = {
  readonly [K in keyof As as As[K] extends Priced ? never : K]: Run<As[K], unknown>;
};

const START: unique symbol = Symbol("start");

export interface Ready<A extends Action, R> {
  readonly action: A;
  readonly [START]: (
    call: Call,
    input: Schema.Json,
  ) => Effect.Effect<
    A["output"]["Encoded"],
    Refused<A["refuses"][number] | GateCode> | Unpaid<A>,
    R | IdempotencyStore
  >;
}

type Services<F> = F extends (...args: never) => Effect.Effect<unknown, unknown, infer R>
  ? R
  : never;

export type Implemented<As extends Actions, Rs extends Runs<As>> = {
  readonly [K in keyof As]: Ready<As[K], K extends keyof Rs ? Services<Rs[K]> : Payments | JobWake>;
};

// The log keeps the name and drops the message, so the code is in the name.
class UndeclaredRefusal extends Error {
  constructor(code: string) {
    super(`The action does not declare the refusal ${code}`);
    this.name = `UndeclaredRefusal/${code}`;
  }
}

// Encoding keeps only the fields of the schema, so a column that a store returned too much stops here.
const toJson = ({ output }: Action, value: Action["output"]["Type"]) =>
  Schema.encodeUnknownEffect(output)(value).pipe(Effect.map(JSON.stringify), Effect.orDie);

// The action may have changed since the answer was saved. One that no longer fits is a defect: to
// show it could leak a removed field, and to run again could do the work twice.
const again = (action: Action, saved: string) =>
  Schema.decodeUnknownEffect(action.output)(JSON.parse(saved)).pipe(
    Effect.orDie,
    Effect.flatMap((value) => toJson(action, value)),
  );

const answer = <R>(action: Action, run: Run<Action, R>, call: Call, { caller, input }: Admitted) =>
  // Suspended, so nothing of the run function happens before its key is claimed.
  Effect.suspend(() => run({ caller, idempotencyKey: call.idempotencyKey }, input)).pipe(
    Effect.catchIf(
      ({ code }) => !action.refuses.includes(code),
      ({ code }) => Effect.die(new UndeclaredRefusal(code)),
    ),
    // Apart from a failure of the run function: from here on, the action has run.
    Effect.flatMap((output) => Effect.exit(toJson(action, output))),
  );

type Work<R> = (
  call: Call,
  admitted: Admitted,
  input: Schema.Json,
) => Effect.Effect<Exit.Exit<string>, Refused | PaymentRequired, R>;

const sell =
  (action: Action, price: Price): Work<Payments | JobWake> =>
  ({ idempotencyKey, payment }, _admitted, input) =>
    idempotencyKey === null
      ? Effect.fail(new Refused("idempotency-key-required"))
      : Payments.use((payments) =>
          payments.settle(
            { action: action.name, input, price, requestKey: idempotencyKey },
            payment,
          ),
        ).pipe(
          Effect.catchTag("OrderKeyReused", ({ code }) => Effect.fail(new Refused(code))),
          Effect.flatMap((sold) => Effect.exit(toJson(action, sold))),
        );

const bindOne = <R>(action: Action, work: Work<R>): Ready<Action, R> => ({
  action,
  [START]: (call, input) =>
    Effect.gen(function* () {
      const admitted = yield* admit(action, call, input);

      return JSON.parse(
        yield* once(action, call, admitted, {
          check: checkBots(action, call),
          work: work(call, admitted, input),
          again: (saved) => again(action, saved),
        }),
      );
    }),
});

export const start = <A extends Action, R>(ready: Ready<A, R>, call: Call, input: Schema.Json) =>
  traced(ready.action, call, ready[START](call, input));

// The first signature keeps the types of each action. The body needs only what they share.
export function bind<As extends Actions, Rs extends Runs<As>>(
  actions: As,
  runs: Rs,
): Implemented<As, Rs>;
export function bind(actions: Actions, runs: Runs<Actions>): Implemented<Actions, Runs<Actions>> {
  checkRules(Object.values(actions));

  return Object.fromEntries(
    Object.entries(actions).map(([key, action]) => {
      const run = runs[key];

      if (action.price !== undefined) {
        if (run !== undefined) {
          throw new Error(
            `${action.name} has a price, so its run function never runs. Take "${key}" out of implement().`,
          );
        }

        return [key, bindOne(action, sell(action, action.price))];
      }

      if (run === undefined) {
        throw new Error(`${action.name} has no run function. Add "${key}" to implement().`);
      }

      return [key, bindOne(action, (call, admitted) => answer(action, run, call, admitted))];
    }),
  );
}
