import { Option, Schema } from "effect";

import { placeholderProblems } from "../../scripts/placeholders.ts";
import type { Values } from "../deploy.ts";
import { askCloudflare, CloudflareFailure } from "./deploy-api.ts";
import { zoneNames } from "./deploy-https.ts";
import { Stop } from "./deploy-token-stop.ts";
import { type Grant, policiesFor, type Right } from "./token-rights.ts";

// The most that one page holds.
const PAGE = 50;

const NEEDS =
  "CLOUDFLARE_API_TOKEN needs Account API Tokens Write on the account, and Zone Read on the zone of the app.";

// Never shows the answer, because one of them holds the new token.
const orStop = <Answer>(decoded: Option.Option<Answer>): Answer =>
  Option.getOrThrowWith(decoded, () => new Stop("The answer of Cloudflare could not be read."));

// What Cloudflare says can hold anything, so the caller hides the secrets in it.
export const describeFailure = ({ kind, message, says }: CloudflareFailure): string => {
  const advice = { denied: NEEDS, outage: "Try again in a few minutes.", other: "" }[kind];

  return [message, says, advice].filter((text) => text !== "").join(" ");
};

export interface Zone {
  readonly id: string;
  readonly name: string;
  // The name of its account.
  readonly owner: string;
}

const decodeZones = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          account: Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) }),
        }),
      ),
    }),
  ),
);

const accountPath = (values: Values): string =>
  `/accounts/${values["CLOUDFLARE_ACCOUNT_ID"] ?? ""}`;

const zoneOf = async (hostname: string, values: Values): Promise<Zone> => {
  const account = values["CLOUDFLARE_ACCOUNT_ID"] ?? "";

  const answers = await Promise.all(
    zoneNames(hostname).map(async (name) => {
      const query = new URLSearchParams({ name, "account.id": account });
      const { result } = orStop(decodeZones(await askCloudflare(`/zones?${query}`, values)));

      return result.filter((zone) => zone.name === name && zone.account.id === account);
    }),
  );

  // The longest name first, so a zone of its own for a subdomain wins.
  const [zone] = answers.flat();

  if (zone === undefined) {
    throw new Stop(`Cloudflare shows no zone for ${hostname} in this account. ${NEEDS}`);
  }

  return { id: zone.id, name: zone.name, owner: zone.account.name ?? "" };
};

// The one zone that holds every hostname of the app.
export const findZone = async (domains: ReadonlyArray<string>, values: Values): Promise<Zone> => {
  const problems = placeholderProblems({ domains });

  if (problems.length > 0) {
    throw new Stop(problems.join("\n"));
  }

  const [zone, ...others] = await Promise.all(domains.map((domain) => zoneOf(domain, values)));

  if (zone === undefined) {
    throw new Stop("cloudflare.config.ts names no domain for production.");
  }

  if (others.some(({ id }) => id !== zone.id)) {
    throw new Stop("The domains of the app are in more than one zone. The token is for one zone.");
  }

  return zone;
};

const decodeGroups = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          scopes: Schema.Array(Schema.String),
          is_selectable: Schema.optionalKey(Schema.Boolean),
        }),
      ),
    }),
  ),
);

// Cloudflare can change a name, and says that only the ID counts. So this looks each ID up, and guesses none.
export const findGrants = async (
  rights: ReadonlyArray<Right>,
  values: Values,
): Promise<ReadonlyArray<Grant>> => {
  const answer = await askCloudflare(`${accountPath(values)}/tokens/permission_groups`, values);
  const groups = orStop(decodeGroups(answer)).result;

  return rights.map((right) => {
    const [group, ...others] = groups.filter(
      ({ name, scopes }) => name === right.name && scopes.includes(right.scope),
    );

    if (group === undefined || others.length > 0) {
      throw new Stop(
        `Cloudflare has ${group === undefined ? "no right" : "more than one right"} with the name ${right.name} for ${right.scope}. Compare hosting/cloudflare/token-rights.ts with Cloudflare's list.`,
      );
    }

    if (group.is_selectable !== true) {
      throw new Stop(`CLOUDFLARE_API_TOKEN may not give the right ${right.name} to a token.`);
    }

    return { ...right, id: group.id };
  });
};

const decodeTokens = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
    }),
  ),
);

// The IDs of the tokens with exactly this name. Cloudflare cannot search by name.
export const tokensNamed = async (name: string, values: Values): Promise<ReadonlyArray<string>> => {
  const read = async (
    page: number,
    before: ReadonlySet<string>,
  ): Promise<ReadonlyArray<string>> => {
    const answer = await askCloudflare(
      `${accountPath(values)}/tokens?page=${page}&per_page=${PAGE}`,
      values,
    );

    const tokens = orStop(decodeTokens(answer)).result.filter(({ id }) => !before.has(id));

    // Only a page with nothing new is the end, also when Cloudflare gives less than was asked for.
    if (tokens.length === 0) {
      return [];
    }

    const rest = await read(page + 1, before.union(new Set(tokens.map(({ id }) => id))));

    return [...tokens.flatMap((token) => (token.name === name ? [token.id] : [])), ...rest];
  };

  return read(1, new Set());
};

export interface Made {
  readonly id: string;
  // The token itself. Empty when Cloudflare gave none.
  readonly value: string;
}

const decodeMade = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Struct({
        id: Schema.String,
        value: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    }),
  ),
);

// Undefined when the answer cannot be read, and then a token can be there. No expiry, because nothing would tell
// the person before the deploys stop.
export const createToken = async (
  name: string,
  grants: ReadonlyArray<Grant>,
  zone: Zone,
  values: Values,
): Promise<Made | undefined> => {
  const place = { account: values["CLOUDFLARE_ACCOUNT_ID"] ?? "", zone: zone.id };

  const answer = await askCloudflare(`${accountPath(values)}/tokens`, values, {
    method: "POST",
    body: { name, policies: policiesFor(grants, place) },
  });

  return Option.match(decodeMade(answer), {
    onNone: () => undefined,
    onSome: ({ result: { id, value } }) => ({ id, value: value ?? "" }),
  });
};

const decodeVerified = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ result: Schema.Struct({ id: Schema.String, status: Schema.String }) }),
  ),
);

// Asks with the new token itself, so it proves that the value works.
export const isActive = async ({ id, value }: Made, values: Values): Promise<boolean> => {
  const answer = await askCloudflare(`${accountPath(values)}/tokens/verify`, {
    ...values,
    CLOUDFLARE_API_TOKEN: value,
  });

  return Option.exists(
    decodeVerified(answer),
    ({ result }) => result.id === id && result.status === "active",
  );
};

const decodeSuccess = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ success: Schema.Literal(true) })),
);

// False when it can still be there. HTTP 200 alone proves nothing.
export const deleteToken = async (id: string, values: Values): Promise<boolean> => {
  try {
    const answer = await askCloudflare(
      `${accountPath(values)}/tokens/${encodeURIComponent(id)}`,
      values,
      { method: "DELETE" },
    );

    return Option.isSome(decodeSuccess(answer));
  } catch (error) {
    return error instanceof CloudflareFailure && error.status === 404;
  }
};
