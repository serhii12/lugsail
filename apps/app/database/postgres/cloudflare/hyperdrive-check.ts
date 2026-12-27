import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { Schema } from "effect";

import type { Missing } from "../../cloudflare.ts";
import type { OwnerTarget } from "./owner-url.ts";

const CF = join(import.meta.dirname, "../../../node_modules/.bin/cf");

// These hosts serve many databases and find yours by a suffix on the user name:
// https://planetscale.com/docs/postgres/connecting/roles and
// https://supabase.com/docs/guides/database/connecting-to-postgres
const SUPABASE_POOLER = /\.pooler\.supabase\.com$/u;
const SUFFIX_HOSTS = [/\.psdb\.cloud$/u, SUPABASE_POOLER];

// Captures the project reference.
const SUPABASE_DIRECT = /^db\.([a-z0-9]+)\.supabase\.co$/u;
const SESSION_PORT = 5432;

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

// One spelling for each address. An IPv6 address comes with or without brackets.
const canonicalHost = (host: string): string => {
  const bare = host.replaceAll(/^\[|\]$/gu, "").toLowerCase();

  return URL.canParse(`http://[${bare}]`) ? new URL(`http://[${bare}]`).hostname : bare;
};

// GitHub's runners have no IPv6, so they need the session pooler. Hyperdrive must use the direct
// host. The project reference is in the user name of the first and the host name of the second.
const isSupabasePair = (host: string, owner: OwnerTarget): boolean => {
  const project = SUPABASE_DIRECT.exec(host)?.[1];

  return (
    project !== undefined &&
    SUPABASE_POOLER.test(owner.host) &&
    owner.port === SESSION_PORT &&
    owner.user.endsWith(`.${project}`)
  );
};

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
  const needsSuffix = SUFFIX_HOSTS.some((suffixHost) => suffixHost.test(canonicalHost(host)));
  const suffix = /\.[^.|]+$/u.exec(owner.user)?.[0];

  if (needsSuffix && suffix === undefined) {
    return [
      "This database host needs a user name that ends in a dot and the branch or project ID. DATABASE_OWNER_URL has none.",
    ];
  }

  const expected = needsSuffix ? `${role}${suffix ?? ""}` : role;

  return user === expected
    ? []
    : [`Hyperdrive ${id} connects as ${user}. It must connect as ${expected}.`];
};

// All zeros is the value before a config exists.
export const missingHyperdrive = (id: string): Missing | undefined =>
  /^[0\s]*$/u.test(id)
    ? {
        what: "Hyperdrive config",
        fix: "The production Hyperdrive ID is empty. Create the config, then put its ID in database/postgres/cloudflare/made.json.",
      }
    : undefined;

export const hyperdriveProblems = async (
  expected: Expected,
  env: NodeJS.ProcessEnv,
): Promise<ReadonlyArray<string>> => {
  const { id, owner } = expected;

  try {
    const { stdout } = await promisify(execFile)(CF, ["hyperdrive", "get", id], {
      env: { ...process.env, ...env },
      timeout: 30_000,
    });

    const { origin, caching } = decodeConfig(stdout);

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
