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

// Does the work exactly one time and gives back its own result, also when `wrap` throws, drops the
// work or does it late.
export const doInside = <A>(wrap: (work: () => A) => A | undefined, work: () => A): A => {
  let done: Result.Result<A, unknown> | undefined;

  const once = (): A => {
    done ??= Result.try(work);

    if (Result.isFailure(done)) {
      throw done.failure;
    }

    return done.success;
  };

  attempt(() => wrap(once));

  return once();
};
