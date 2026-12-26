import { Effect, type Schema } from "effect";

import type { Action, Actions, Call, Implemented, Ready, Run, Runs } from "../action.ts";
import { admit } from "./gate.ts";
import { checkRules } from "./rules.ts";

export const ADMIT: unique symbol = Symbol("admit");

const bindOne = <A extends Action, R>(action: A, run: Run<A, R>): Ready<A, R> => ({
  action,
  [ADMIT]: (call: Call, input: Schema.Json) =>
    Effect.map(admit(action, call, input), (decoded) => run(call, decoded)),
});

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
