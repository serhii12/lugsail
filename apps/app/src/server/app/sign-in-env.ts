import { Redacted, Schema } from "effect";

import type { HostEnv } from "../../../hosting/host.ts";
import type { SignInProvider } from "../../../settings.ts";
import { ALGORITHMS, signInProblems } from "./settings-rules.ts";

type Providers = readonly [SignInProvider, ...SignInProvider[]];

export interface SignInEnv {
  // The browser signs in at the first.
  readonly providers: Providers;
  readonly clientSecret: Redacted.Redacted;
  readonly appOrigin: string;
}

class SignInNotConfigured extends Error {
  override readonly name = "SignInNotConfigured";
}

const decodeProviders: (text: string | undefined) => Providers = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.NonEmptyArray(
      Schema.Struct({
        issuer: Schema.String,
        jwksUrl: Schema.String,
        audience: Schema.String,
        clientId: Schema.String,
        idTokenAlgorithm: Schema.Literals(ALGORITHMS),
        registration: Schema.Literals(["open", "linked"]),
        scopes: Schema.NullOr(Schema.Struct({ read: Schema.String, write: Schema.String })),
      }),
    ),
  ),
);

// Sign-in works with all of its settings or not at all.
export const signInEnv = (env: HostEnv): SignInEnv => {
  if (signInProblems(env).size > 0) {
    throw new SignInNotConfigured("Sign-in is on, but a setting is missing or wrong");
  }

  return {
    providers: decodeProviders(env.AUTH_PROVIDERS),
    clientSecret: Redacted.make(env.AUTH_CLIENT_SECRET ?? ""),
    appOrigin: env.APP_ORIGIN,
  };
};
