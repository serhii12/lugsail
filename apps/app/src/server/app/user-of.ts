import { Option } from "effect";
import type { Context } from "hono";

import { Auth, type Identity } from "../business/auth/auth.ts";
import { sha256Hex } from "../foundation/crypto.ts";
import type { UserId } from "../foundation/ids.ts";
import type { AppEnv } from "./env.ts";
import { runEffect } from "./run-effect.ts";
import type { SignInEnv } from "./sign-in-env.ts";

// The issuer of the identity decides whether it may make a user, so no caller can bring the rule of
// another provider. None when nobody tied it and it may not.
export const userOf = async (
  c: Context<AppEnv>,
  { providers }: Pick<SignInEnv, "providers">,
  identity: Identity,
): Promise<Option.Option<UserId>> => {
  const provider = providers.find(({ issuer }) => issuer === identity.issuer);

  if (provider === undefined) {
    return Option.none();
  }

  // Not its place in the list, which changes during a change of provider.
  c.var.event.set("auth_provider", (await sha256Hex(identity.issuer)).slice(0, 8));

  return runEffect(
    c,
    Auth.use((auth) => auth.userOf(identity, provider.registration === "open")),
  );
};
