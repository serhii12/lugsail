import { Effect, type Schema } from "effect";

import type { Action, Call, GateCode } from "../action.ts";
import { admit } from "./gate.ts";
import type { Refused } from "./refused.ts";
import { checkRules } from "./rules.ts";

type Actions = Readonly<Record<string, Action>>;

type Run<A extends Action, R> = (
  call: Call,
  input: A["input"]["Type"],
) => Effect.Effect<A["output"]["Type"], Refused<A["refuses"][number]>, R>;

export type Runs<As extends Actions> = { readonly [K in keyof As]: Run<As[K], unknown> };

const START: unique symbol = Symbol("start");

export interface Ready<A extends Action, R> {
  readonly action: A;
  readonly [START]: (
    call: Call,
    input: Schema.Json,
  ) => Effect.Effect<A["output"]["Type"], Refused<A["refuses"][number] | GateCode>, R>;
}

type Services<F> = F extends (...args: never) => Effect.Effect<unknown, unknown, infer R>
  ? R
  : never;

export type Implemented<As extends Actions, Rs extends Runs<As>> = {
  readonly [K in keyof As]: Ready<As[K], Services<Rs[K]>>;
};

// The log keeps the name and drops the message, so the code is in the name.
class UndeclaredRefusal extends Error {
  constructor(code: string) {
    super(`The action does not declare the refusal ${code}`);
    this.name = `UndeclaredRefusal/${code}`;
  }
}

const bindOne = <A extends Action, R>(action: A, run: Run<A, R>): Ready<A, R> => ({
  action,
  [START]: (call, input) =>
    Effect.flatMap(admit(action, call, input), (decoded) =>
      run(call, decoded).pipe(
        Effect.catchIf(
          ({ code }) => !action.refuses.includes(code),
          ({ code }) => Effect.die(new UndeclaredRefusal(code)),
        ),
      ),
    ),
});

export const start = <A extends Action, R>(ready: Ready<A, R>, call: Call, input: Schema.Json) =>
  ready[START](call, input);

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

      if (run === undefined) {
        throw new Error(`${action.name} has no run function. Add "${key}" to implement().`);
      }

      return [key, bindOne(action, run)];
    }),
  );
}
