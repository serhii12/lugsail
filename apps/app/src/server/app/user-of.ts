import type { Option } from "effect";
import type { Context } from "hono";

import type { SignInProvider } from "../../../settings.ts";
import { Auth, type Identity } from "../business/auth/auth.ts";
import { sha256Hex } from "../foundation/crypto.ts";
import type { UserId } from "../foundation/ids.ts";
import type { AppEnv } from "./env.ts";
import { runEffect } from "./run-effect.ts";

// The user of an identity that this provider vouched for. None when it may not make users, and nobody
// tied this identity to one.
export const userOf = async (
  c: Context<AppEnv>,
  { issuer, registration }: SignInProvider,
  identity: Identity,
): Promise<Option.Option<UserId>> => {
  // Not its place in the list, which changes during a change of provider.
  c.var.event.set("auth_provider", (await sha256Hex(issuer)).slice(0, 8));

  return runEffect(
    c,
    Auth.use((auth) => auth.userOf(identity, registration === "open")),
  );
};
