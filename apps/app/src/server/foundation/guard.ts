// Keeps a tool that only watches, such as tracing, from breaking the work that it watches.
import { Result } from "effect";

// Undefined when the call throws.
export const attempt = <A>(call: () => A): A | undefined => {
  try {
    return call();
  } catch {
    return undefined;
  }
};

interface Progress<A> {
  work?: (() => A) | undefined;
  done?: Result.Result<A, unknown> | undefined;
}

const valueOf = <A>(done: Result.Result<A, unknown>): A => {
  if (Result.isFailure(done)) {
    throw done.failure;
  }

  return done.success;
};

// Does the work exactly one time and gives back its own result, also when `wrap` throws, drops the
// work or does it late. A late call gets undefined.
export const doInside = <A>(
  wrap: (work: () => A | undefined) => A | undefined,
  work: () => A,
): A => {
  const state: Progress<A> = { work };

  const once = (): A | undefined => {
    if (state.work !== undefined) {
      state.done = Result.try(state.work);
      state.work = undefined;
    }

    return state.done === undefined ? undefined : valueOf(state.done);
  };

  // Not `attempt`: its closure would keep `wrap`, and all that it holds, as long as a host keeps `once`.
  try {
    wrap(once);
  } catch {
    // The result below says what the work did.
  }

  const done = state.done ?? Result.try(work);

  state.work = undefined;
  state.done = undefined;

  return valueOf(done);
};
