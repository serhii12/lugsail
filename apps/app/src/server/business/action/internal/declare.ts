import type { Action } from "../action.ts";

const declared = new Map<string, Action>();

// A type parameter turns off the compiler's check for unknown properties. This puts it back.
export type OnlyKnown<A> = { readonly [K in Exclude<keyof A, keyof Action>]: never };

export const declare = <A extends Action>(action: A): A => {
  // A saved answer is found by the name, so a second action must not get the answers of the first.
  // Only the dev server has `hot`. It runs an edited file again while this one stays loaded, so the
  // new action takes the place of the old one there.
  if (declared.has(action.name) && import.meta.hot === undefined) {
    throw new Error(`Two actions are named ${action.name}. Give one of them another name.`);
  }

  declared.set(action.name, action);

  return action;
};

export const declaredActions = (): ReadonlySet<Action> => new Set(declared.values());
