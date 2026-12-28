import { Schema } from "effect";
import type { Miniflare } from "miniflare";

// Runs in the Worker, next to the real binding. One request is one call of D1.
export const D1_WORKER = `
const run = async ({ method, statements, args }) => {
  const prepared = statements.map(({ sql, values }) =>
    values === null ? DB.prepare(sql) : DB.prepare(sql).bind(...values));

  return method === "batch" ? DB.batch(prepared) : prepared[0][method](...args);
};

const answer = async (request) => {
  try {
    return Response.json({ result: await run(await request.json()) });
  } catch (error) {
    return Response.json({ message: error.message, cause: error.cause?.message }, { status: 500 });
  }
};

addEventListener("fetch", (event) => event.respondWith(answer(event.request)));
`;

// JSON would change any other value without a word, such as undefined into null.
const Values = Schema.Array(
  Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null]),
);

const checkValues = Schema.decodeUnknownSync(Values);

interface Statement {
  readonly sql: string;
  // Null for a statement that nothing was bound to.
  readonly values: typeof Values.Type | null;
}

interface Call {
  readonly method: "all" | "batch" | "first" | "raw" | "run";
  readonly statements: ReadonlyArray<Statement>;
  readonly args?: ReadonlyArray<string | { readonly columnNames?: boolean }>;
}

// The binding of this Miniflare, with a statement kept here until it runs.
//
// The proxy of Miniflare keeps each statement in the Worker, and frees it there once Node collects its own
// half. It does so also while a call that names the statement is still on its way, so under load that call
// fails with an AssertionError. It also blocks Node for a round trip in each `prepare` and each `bind`.
export const localClient = (miniflare: Miniflare, binding: D1Database): D1Database => {
  const known = new WeakMap<D1PreparedStatement, Statement>();

  const send = async ({ method, statements, args = [] }: Call) => {
    const response = await miniflare.dispatchFetch("http://d1.local/", {
      method: "POST",
      body: JSON.stringify({ method, statements, args }),
    });

    const answer = JSON.parse(await response.text());

    if (!response.ok) {
      throw new Error(
        answer.message,
        answer.cause === undefined ? undefined : { cause: new Error(answer.cause) },
      );
    }

    return answer.result;
  };

  const prepared = (statement: Statement): D1PreparedStatement => {
    const statements = [statement];

    const made: D1PreparedStatement = {
      bind: (...values) => prepared({ sql: statement.sql, values: checkValues(values) }),
      all: () => send({ method: "all", statements }),
      run: () => send({ method: "run", statements }),
      first: (column?: string) =>
        send({ method: "first", statements, args: column === undefined ? [] : [column] }),
      raw: (options?: { readonly columnNames?: boolean }) =>
        send({ method: "raw", statements, args: options === undefined ? [] : [options] }),
    };

    known.set(made, statement);

    return made;
  };

  const statementOf = (made: D1PreparedStatement): Statement => {
    const statement = known.get(made);

    if (statement === undefined) {
      throw new Error("This statement is of another database.");
    }

    return statement;
  };

  return {
    prepare: (sql) => prepared({ sql, values: null }),
    batch: async (statements) => send({ method: "batch", statements: statements.map(statementOf) }),
    exec: (sql) => binding.exec(sql),
    withSession: (constraint) => binding.withSession(constraint),
    dump: () => binding.dump(),
  };
};
