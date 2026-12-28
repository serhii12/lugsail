import { Option, Schema } from "effect";

import type { CloudflareApi } from "./cloudflare-api.ts";

// What the stand-in asks of a handler. Taken from the one type that every project has, so that a project
// without D1 exports nothing that it does not use.
type Serve = Parameters<CloudflareApi["serve"]>[1];

type Asked = Parameters<Serve>[0];

export type Served = Awaited<ReturnType<Serve>>;

type Json = NonNullable<Served["result"]>;

// REST takes each value as text, and nothing else. With no values, `cf` leaves `params` out.
const decodeQuery = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      sql: Schema.String,
      params: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
    }),
  ),
);

const decodeRows = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Record(Schema.String, Schema.Union([Schema.Null, Schema.String, Schema.Number])),
  ),
);

type Query = Option.Option.Value<ReturnType<typeof decodeQuery>>;

export interface D1Rest {
  readonly sent: () => ReadonlyArray<Query>;
  readonly forget: () => void;
  // The SQL still runs, and each answer says this about the rows that it changed.
  readonly claim: (meta: { readonly changes?: number }) => void;
  // Runs this before the next request with this text in its SQL. What it returns is the answer, and then the
  // SQL does not run.
  readonly before: (text: string, run: () => Promise<Served | undefined>) => void;
}

const refusalOf = (
  { method, authorization, contentType }: Asked,
  token: string | undefined,
): Served | undefined => {
  if (method !== "POST") {
    return { status: 405 };
  }

  if (authorization !== `Bearer ${token}`) {
    return { status: 401 };
  }

  return contentType === "application/json" ? undefined : { status: 415 };
};

// The `query` address of D1 over REST. It runs the SQL on this local database.
export const serveD1 = (
  api: CloudflareApi,
  id: string,
  db: () => D1Database,
  token = api.env["CLOUDFLARE_API_TOKEN"],
): D1Rest => {
  let changed: { readonly changes?: number } | undefined;
  let sent: Query[] = [];
  let hooks: { readonly text: string; readonly run: () => Promise<Served | undefined> }[] = [];

  const answer = async ({ sql, params }: Query): Promise<Served> => {
    try {
      const { results, meta } = await db()
        .prepare(sql)
        .bind(...(params ?? []))
        .all();

      const result: Json = [
        { success: true, results: decodeRows(results), meta: changed ?? { changes: meta.changes } },
      ];

      return { status: 200, result };
    } catch (error) {
      return { status: 400, message: String(error) };
    }
  };

  api.serve(`/d1/database/${id}/query`, async (asked) => {
    const refusal = refusalOf(asked, token);

    if (refusal !== undefined) {
      return refusal;
    }

    const decoded = decodeQuery(asked.body);

    if (Option.isNone(decoded)) {
      return { status: 400, message: "not a query" };
    }

    const query = decoded.value;
    const hook = hooks.find(({ text }) => query.sql.includes(text));

    sent.push(query);
    hooks = hooks.filter((each) => each !== hook);

    return (await hook?.run()) ?? answer(query);
  });

  return {
    sent: () => sent,
    forget: () => {
      sent = [];
      hooks = [];
      changed = undefined;
    },
    claim: (meta) => {
      changed = meta;
    },
    before: (text, run) => {
      hooks.push({ text, run });
    },
  };
};
