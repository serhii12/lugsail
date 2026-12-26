import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { Schema } from "effect";

import type { OwnerTarget } from "./owner-url.ts";

const CF = join(import.meta.dirname, "../../node_modules/.bin/cf");

// These hosts serve many databases and find yours by a suffix on the user name:
// https://planetscale.com/docs/postgres/connecting/roles and
// https://supabase.com/docs/guides/database/connecting-to-postgres
const SUFFIX_HOSTS = [/\.psdb\.cloud$/u, /\.pooler\.supabase\.com$/u];

const decodeConfig = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      origin: Schema.Struct({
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
  const same = {
    host: origin.host?.toLowerCase() === owner.host,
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

const userProblems = ({ id, role, owner }: Expected, user: string): ReadonlyArray<string> => {
  const needsSuffix = SUFFIX_HOSTS.some((host) => host.test(owner.host));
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

export const emptyIdProblems = (id: string): ReadonlyArray<string> =>
  /^[0\s]*$/u.test(id)
    ? [
        "The production Hyperdrive ID is empty. Create the config, then put its ID in database/postgres/binding.ts.",
      ]
    : [];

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
      ...targetProblems(id, origin, owner),
      ...userProblems(expected, origin.user),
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
