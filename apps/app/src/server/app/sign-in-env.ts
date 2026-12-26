const NAMES = [
  "AUTH_ISSUER",
  "AUTH_AUDIENCE",
  "AUTH_JWKS_URL",
  "AUTH_CLIENT_ID",
  "AUTH_CLIENT_SECRET",
  "AUTH_ID_TOKEN_ALG",
] as const;

export type SignInEnv = Env & Readonly<Record<(typeof NAMES)[number], string>>;

class SignInNotConfigured extends Error {
  override readonly name = "SignInNotConfigured";
}

const isComplete = (env: Env): env is SignInEnv => NAMES.every((name) => (env[name] ?? "") !== "");

// Sign-in works with all of its settings or not at all.
export const signInEnv = (env: Env): SignInEnv => {
  if (!isComplete(env)) {
    throw new SignInNotConfigured("Sign-in is on, but a setting is missing");
  }

  return env;
};
