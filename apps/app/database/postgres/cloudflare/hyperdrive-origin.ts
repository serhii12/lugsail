import type { OwnerTarget } from "./owner-url.ts";

// These hosts serve many databases and find yours by a suffix on the user name:
// https://planetscale.com/docs/postgres/connecting/roles and
// https://supabase.com/docs/guides/database/connecting-to-postgres
const SUPABASE_POOLER = /\.pooler\.supabase\.com$/u;
const SUFFIX_HOSTS = [/\.psdb\.cloud$/u, SUPABASE_POOLER];

// Captures the project reference.
const SUPABASE_DIRECT = /^db\.([a-z0-9]+)\.supabase\.co$/u;
const SESSION_PORT = 5432;

export const NO_SUFFIX =
  "This database host needs a user name that ends in a dot and the branch or project ID. DATABASE_OWNER_URL has none.";

const withoutBrackets = (host: string): string => host.replaceAll(/^\[|\]$/gu, "");

// One spelling for each address. An IPv6 address comes with or without brackets.
export const canonicalHost = (host: string): string => {
  const bare = withoutBrackets(host).toLowerCase();

  return URL.canParse(`http://[${bare}]`) ? new URL(`http://[${bare}]`).hostname : bare;
};

const suffixOf = (user: string): string | undefined => /\.[^.|]+$/u.exec(user)?.[0];

// Supabase signs the certificate of this address itself.
export const isSupabaseDirect = (host: string): boolean => SUPABASE_DIRECT.test(host);

// GitHub's runners have no IPv6, so they need the session pooler. Hyperdrive must use the direct
// host. The project reference is in the user name of the first and the host name of the second.
export const isSupabasePair = (host: string, owner: OwnerTarget): boolean => {
  const project = SUPABASE_DIRECT.exec(host)?.[1];

  return (
    project !== undefined &&
    SUPABASE_POOLER.test(owner.host) &&
    owner.port === SESSION_PORT &&
    owner.user.endsWith(`.${project}`)
  );
};

// The user name of this role at this host. Undefined when the host needs a suffix and the owner has none.
export const userAt = (host: string, role: string, owner: OwnerTarget): string | undefined => {
  if (!SUFFIX_HOSTS.some((suffixHost) => suffixHost.test(canonicalHost(host)))) {
    return role;
  }

  const suffix = suffixOf(owner.user);

  return suffix === undefined ? undefined : `${role}${suffix}`;
};

type Found =
  | { readonly ok: true; readonly origin: OwnerTarget }
  | { readonly ok: false; readonly problem: string };

// Where Hyperdrive has to connect, and as whom, when the migrations go to the database of the owner.
export const originFor = (role: string, owner: OwnerTarget): Found => {
  const isPooler = SUPABASE_POOLER.test(owner.host);

  const host = isPooler
    ? `db.${suffixOf(owner.user)?.slice(1) ?? ""}.supabase.co`
    : withoutBrackets(owner.host);

  if (isPooler && !isSupabasePair(host, owner)) {
    return {
      ok: false,
      problem: `With the pooler of Supabase, DATABASE_OWNER_URL needs port ${SESSION_PORT} and a user name that ends in a dot and the project reference.`,
    };
  }

  const user = userAt(host, role, owner);

  return user === undefined
    ? { ok: false, problem: NO_SUFFIX }
    : { ok: true, origin: { host, port: owner.port, database: owner.database, user } };
};
