const EXAMPLE = "postgresql://<user>:<password>@<host>:5432/<database>?sslmode=verify-full";

const EMPTY = `DATABASE_OWNER_URL has no value. Set it to the owner role's direct connection string: ${EXAMPLE}`;

const UNREADABLE = `DATABASE_OWNER_URL cannot be read. Its value is not shown, because it holds a password. It must look like ${EXAMPLE}. In the password, write % as %25, @ as %40, / as %2F, # as %23, ? as %3F, : as %3A and a space as %20.`;

const NOT_VERIFIED = `DATABASE_OWNER_URL must have sslmode=verify-full, once, so that the connection is encrypted and the server is checked. It must look like ${EXAMPLE}.`;

// The driver lets these replace the address in front of the question mark.
const REPLACES_ADDRESS = ["host", "port", "user", "password", "dbname"];
const REPLACED = `DATABASE_OWNER_URL must have its address in front of the question mark only. Of ${REPLACES_ADDRESS.join(", ")}, use none after it. It must look like ${EXAMPLE}.`;

export interface OwnerTarget {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
}

type OwnerUrl =
  | { readonly ok: true; readonly url: string; readonly target: OwnerTarget }
  | { readonly ok: false; readonly problem: string };

// A password with a bare @, / or # still parses, with a piece of it as the host or the path.
const looksCutUp = (value: string): boolean =>
  value.split("@").length !== 2 || /[\s#]/u.test(value);

const parse = (value: string): URL | undefined => {
  try {
    const url = new URL(value);

    return /^postgres(?:ql)?:$/u.test(url.protocol) &&
      [url.username, url.password, url.hostname].every((part) => decodeURIComponent(part) !== "") &&
      /^\/[^/]+$/u.test(decodeURIComponent(url.pathname))
      ? url
      : undefined;
  } catch {
    return undefined;
  }
};

// The only reader of the production connection string. No message holds any part of the value.
export const readOwnerUrl = (raw: string | undefined): OwnerUrl => {
  const value = (raw ?? "").trim();

  if (value === "") {
    return { ok: false, problem: EMPTY };
  }

  const url = looksCutUp(value) ? undefined : parse(value);

  if (url === undefined) {
    return { ok: false, problem: UNREADABLE };
  }

  const query = url.searchParams;

  if (REPLACES_ADDRESS.some((name) => query.has(name))) {
    return { ok: false, problem: REPLACED };
  }

  if (query.getAll("sslmode").join() !== "verify-full") {
    return { ok: false, problem: NOT_VERIFIED };
  }

  return {
    ok: true,
    url: value,
    target: {
      host: url.hostname.toLowerCase(),
      port: url.port === "" ? 5432 : Number(url.port),
      database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username),
    },
  };
};
