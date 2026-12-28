import { Option, Schema } from "effect";

import { runGh } from "./github.ts";
import { Stop } from "./stop.ts";

const HEADERS = ["Accept: application/vnd.github+json", "X-GitHub-Api-Version: 2026-03-10"];

// By itself, `gh` names no type for a body from stdin.
const BODY = ["--header", "Content-Type: application/json", "--input", "-"];

// The most that one page holds.
const PAGE = 100;

export interface Reply {
  readonly ok: boolean;
  // Of HTTP, for a refusal. Undefined when there was no answer.
  readonly status: number | undefined;
  readonly body: string;
  // Why it was refused, for a person. It can hold anything, so the caller hides the secrets in it.
  readonly says: string;
}

const decodeErrors = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      errors: Schema.Array(
        Schema.Union([Schema.String, Schema.Struct({ message: Schema.String })]),
      ),
    }),
  ),
);

const isText = Schema.is(Schema.String);

// `gh` itself prints only the message, and not what is wrong in the body.
const detailsIn = (body: string): ReadonlyArray<string> =>
  Option.match(decodeErrors(body), {
    onNone: () => [],
    onSome: ({ errors }) => errors.map((error) => (isText(error) ? error : error.message)),
  });

// One call to the API of github.com, with the login of the person.
export const askGitHub = async (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: Schema.Json,
): Promise<Reply> => {
  const { ok, stdout, stderr } = await runGh(
    [
      "api",
      "--hostname",
      "github.com",
      "--method",
      method,
      ...HEADERS.flatMap((header) => ["--header", header]),
      ...(body === undefined ? [] : BODY),
      path,
    ],
    body === undefined ? "" : JSON.stringify(body),
  );

  const [, status] = /^gh: .*\bHTTP (\d{3})\)?$/mu.exec(stderr) ?? [];

  return {
    ok,
    status: status === undefined ? undefined : Number(status),
    body: stdout,
    says: ok ? "" : [stderr.trim() || "gh gave no answer.", ...detailsIn(stdout)].join(" "),
  };
};

type Decode<Answer> = (body: string) => Option.Option<Answer>;

// What GitHub answered. `what` names it in the sentence for the person.
export const readReply = <Answer>(reply: Reply, decode: Decode<Answer>, what: string): Answer => {
  if (!reply.ok) {
    throw new Stop(`GitHub did not show ${what}. ${reply.says}`);
  }

  return Option.getOrThrowWith(
    decode(reply.body),
    () => new Stop(`What GitHub says about ${what} could not be read.`),
  );
};

// Every item of a list that comes in pages.
export const readPages = async <Item>(
  read: (query: string) => Promise<ReadonlyArray<Item>>,
  page = 1,
): Promise<ReadonlyArray<Item>> => {
  const items = await read(`per_page=${PAGE}&page=${page}`);

  return items.length < PAGE ? items : [...items, ...(await readPages(read, page + 1))];
};

// One after the other. The first that throws ends it.
export const inOrder = async <Item>(
  [first, ...rest]: ReadonlyArray<Item>,
  run: (item: Item) => Promise<void>,
): Promise<void> => {
  if (first !== undefined) {
    await run(first);
    await inOrder(rest, run);
  }
};
