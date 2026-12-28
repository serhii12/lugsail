import { Schema } from "effect";

import { askCf } from "../../../hosting/cloudflare/cf.ts";
import type { Values } from "../../../hosting/deploy.ts";
import type { Missing } from "../../cloudflare.ts";
import { canonicalHost, isSupabasePair, NO_SUFFIX, userAt } from "./hyperdrive-origin.ts";
import type { OwnerTarget } from "./owner-url.ts";

const decodeConfig = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      origin: Schema.Struct({
        scheme: Schema.String,
        host: Schema.optionalKey(Schema.String),
        port: Schema.optionalKey(Schema.Number),
        database: Schema.String,
        user: Schema.String,
      }),
      caching: Schema.optionalKey(Schema.Struct({ disabled: Schema.optionalKey(Schema.Boolean) })),
    }),
  ),
);

type Origin = ReturnType<typeof decodeConfig>["origin"];

interface Expected {
  readonly id: string;
  readonly role: string;
  readonly owner: OwnerTarget;
}

const targetProblems = (id: string, origin: Origin, owner: OwnerTarget): ReadonlyArray<string> => {
  const host = canonicalHost(origin.host ?? "");

  const same = {
    host: host === canonicalHost(owner.host) || isSupabasePair(host, owner),
    port: (origin.port ?? 5432) === owner.port,
    database: origin.database === owner.database,
  };

  return Object.entries(same).flatMap(([part, matches]) =>
    matches
      ? []
      : [
          `Hyperdrive ${id} and DATABASE_OWNER_URL name another ${part}, so the check and the migrations would look at the wrong database.`,
        ],
  );
};

const userProblems = (
  { id, role, owner }: Expected,
  { host = "", user }: Origin,
): ReadonlyArray<string> => {
  const expected = userAt(host, role, owner);

  if (expected === undefined) {
    return [NO_SUFFIX];
  }

  return user === expected
    ? []
    : [`Hyperdrive ${id} connects as ${user}. It must connect as ${expected}.`];
};

// The value before a config exists.
const PLACEHOLDER = "0".repeat(32);

// Any other value is a mistake: a release that took it for "none yet" would make a second config.
export const missingHyperdrive = (id: string): Missing | undefined =>
  id === PLACEHOLDER
    ? {
        what: "Hyperdrive config",
        fix: "The production Hyperdrive ID is empty. Run `vp run deploy` on your own machine to make the config, then commit database/postgres/cloudflare/made.json.",
      }
    : undefined;

// Of a config that exists.
export const HyperdriveId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{32}$/u),
  Schema.makeFilter((id) => id !== PLACEHOLDER),
);

const isHyperdriveId = Schema.is(HyperdriveId);

// The file can hold any JSON, whatever the type says.
export const idProblems = (id: string): ReadonlyArray<string> =>
  isHyperdriveId(id)
    ? []
    : [
        "The production Hyperdrive ID is not a real one. It has 32 characters, each 0 to 9 or a to f. Put the ID of the config in database/postgres/cloudflare/made.json.",
      ];

export const hyperdriveProblems = async (
  expected: Expected,
  env: Values,
): Promise<ReadonlyArray<string>> => {
  const { id, owner } = expected;

  try {
    const { origin, caching } = decodeConfig(await askCf(env, ["hyperdrive", "get", id]));

    return [
      ...(/^postgres(?:ql)?$/u.test(origin.scheme)
        ? []
        : [`Hyperdrive ${id} is for ${origin.scheme}. It must be for postgres.`]),
      ...targetProblems(id, origin, owner),
      ...userProblems(expected, origin),
      ...(caching?.disabled === true
        ? []
        : [
            `Query caching is on for Hyperdrive ${id}, so a read can be a minute old. Run in apps/app: vp exec cf hyperdrive edit ${id} --caching-disabled`,
          ]),
    ];
  } catch {
    return [
      `cf could not read Hyperdrive ${id}. Check the ID, and give the API token Hyperdrive Read.`,
    ];
  }
};
