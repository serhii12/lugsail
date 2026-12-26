import type { Action } from "../action.ts";

const declared = new Set<Action>();

// A type parameter turns off the compiler's check for unknown properties. This puts it back.
export type OnlyKnown<A> = { readonly [K in Exclude<keyof A, keyof Action>]: never };

export const declare = <A extends Action>(action: A): A => {
  declared.add(action);

  return action;
};

export const declaredActions = (): ReadonlySet<Action> => declared;
