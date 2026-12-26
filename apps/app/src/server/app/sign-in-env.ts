import type { SIGN_IN_NAMES } from "./settings-rules.ts";
import { signInProblems } from "./settings-rules.ts";

export type SignInEnv = Env & Readonly<Record<(typeof SIGN_IN_NAMES)[number], string>>;

class SignInNotConfigured extends Error {
  override readonly name = "SignInNotConfigured";
}

const isComplete = (env: Env): env is SignInEnv => signInProblems(env).size === 0;

// Sign-in works with all of its settings or not at all.
export const signInEnv = (env: Env): SignInEnv => {
  if (!isComplete(env)) {
    throw new SignInNotConfigured("Sign-in is on, but a setting is missing or wrong");
  }

  return env;
};
