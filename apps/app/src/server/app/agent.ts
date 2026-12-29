import { Option, Predicate, Schema } from "effect";
import type { JWTPayload } from "jose";

import type { SignInProvider } from "../../../settings.ts";
import type { Agent } from "../business/action/action.ts";
import { sha256Hex } from "../foundation/crypto.ts";
import { ClientId } from "../foundation/ids.ts";

const Client = Schema.optionalKey(ClientId);

// RFC 9068 calls it `client_id`. Not every provider does.
const decodeClients = Schema.decodeUnknownOption(
  Schema.Struct({ client_id: Client, azp: Client, appid: Client, cid: Client }),
);

// RFC 9068 has one text in `scope`. Some send `scp`, as a text or a list.
const decodeGrants = Schema.decodeUnknownOption(
  Schema.Struct({
    scope: Schema.optionalKey(Schema.String),
    scp: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  }),
);

const namesIn = (grant: string | ReadonlyArray<string>): ReadonlySet<string> =>
  new Set((Predicate.isString(grant) ? grant.split(" ") : grant).filter((name) => name !== ""));

const clientOf = (claims: JWTPayload): Option.Option<ClientId | null> =>
  Option.flatMap(decodeClients(claims), (found) => {
    const [first = null, ...others] = new Set(Object.values(found));

    return others.length === 0 ? Option.some(first) : Option.none();
  });

const mayOf = (
  claims: JWTPayload,
  scopes: SignInProvider["scopes"],
): Option.Option<Agent["may"]> => {
  if (scopes === null) {
    return Option.some("write");
  }

  return Option.flatMap(decodeGrants(claims), ({ scope, scp }) => {
    const granted = namesIn(scope ?? scp ?? "");

    if (granted.symmetricDifference(namesIn(scp ?? scope ?? "")).size > 0) {
      return Option.none();
    }

    if (granted.has(scopes.write)) {
      return Option.some("write");
    }

    return Option.some(granted.has(scopes.read) ? "read" : "nothing");
  });
};

// None when the claims do not fit, or name two clients or two lists of scopes: then nobody can say
// who calls, or what it may do.
export const agentOf = (
  claims: JWTPayload,
  { scopes }: Pick<SignInProvider, "scopes">,
): Option.Option<Agent> => Option.all({ clientId: clientOf(claims), may: mayOf(claims, scopes) });

// The ID itself can be a long address, so the log and the keys of a limit get this.
export const clientHash = async (clientId: ClientId): Promise<string> =>
  (await sha256Hex(clientId)).slice(0, 32);
