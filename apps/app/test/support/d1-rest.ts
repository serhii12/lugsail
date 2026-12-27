import { Schema } from "effect";

import type { CloudflareApi, Json, Served } from "./cloudflare-api.ts";

// REST takes each value as text, and nothing else.
const decodeQuery = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ sql: Schema.String, params: Schema.Array(Schema.String) })),
);

const decodeRows = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Record(Schema.String, Schema.Union([Schema.Null, Schema.String, Schema.Number])),
  ),
);

export type Query = ReturnType<typeof decodeQuery>;

export interface D1Rest {
  readonly sent: () => ReadonlyArray<Query>;
  readonly forget: () => void;
  // Runs this before the next request with this text in its SQL. What it returns is the answer, and then the
  // SQL does not run.
  readonly before: (text: string, run: () => Promise<Served | undefined>) => void;
}

// The `query` address of D1 over REST. It runs the SQL on this local database.
export const serveD1 = (api: CloudflareApi, id: string, db: () => D1Database): D1Rest => {
  let sent: Query[] = [];
  let hooks: { readonly text: string; readonly run: () => Promise<Served | undefined> }[] = [];

  const answer = async ({ sql, params }: Query): Promise<Served> => {
    try {
      const { results, meta } = await db()
        .prepare(sql)
        .bind(...params)
        .all();

      const result: Json = [
        { success: true, results: decodeRows(results), meta: { changes: meta.changes } },
      ];

      return { status: 200, result };
    } catch (error) {
      return { status: 400, message: String(error) };
    }
  };

  api.serve(`/d1/database/${id}/query`, async (body) => {
    const query = decodeQuery(body);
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
    },
    before: (text, run) => {
      hooks.push({ text, run });
    },
  };
};
