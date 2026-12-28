import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { Schema } from "effect";

const ACCOUNT = "0123456789abcdef0123456789abcdef";

const Port = Schema.Struct({ port: Schema.Number });

type Json =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json | undefined };

// What a request gets. `message` is what Cloudflare says about a failure.
interface Served {
  readonly status: number;
  readonly result?: Json;
  readonly message?: string;
  // The whole body, in place of the usual one.
  readonly raw?: string;
}

interface Asked {
  readonly method: string | undefined;
  readonly authorization: string | undefined;
  readonly contentType: string | undefined;
  readonly body: string;
}

export interface CloudflareApi {
  // What `cf` needs to talk to this server and not to Cloudflare.
  readonly env: Readonly<Record<string, string>>;
  // With `holding`, only for a request with that text in its body.
  readonly answer: (path: string, result: Json, holding?: string) => void;
  // Refuses each request for this path with an HTTP status, until a newer answer.
  readonly fail: (path: string, status: number) => void;
  // Answers each request for this path, over any other answer.
  readonly serve: (path: string, run: (asked: Asked) => Promise<Served>) => void;
  // Runs this before each answer to a request for this path, so that one request can change the others.
  readonly when: (path: string, run: () => void) => void;
  // The end of each path that was asked for, after the ID of the account.
  readonly asked: () => ReadonlyArray<string>;
  // Clears every answer, server, hook and recorded request, keeping the listening server open.
  readonly reset: () => void;
  readonly stop: () => Promise<void>;
}

// The real `cf` command calls this server, so its flags and output are part of the test.
export const startCloudflareApi = async (): Promise<CloudflareApi> => {
  const answers: { path: string; result: Json; holding: string; status: number }[] = [];
  const asked: string[] = [];
  const servers: { path: string; run: (asked: Asked) => Promise<Served> }[] = [];
  const hooks: { path: string; run: () => void }[] = [];

  const answerTo = async (url: string, request: Asked): Promise<Served> => {
    const end = url.split(`/accounts/${ACCOUNT}`)[1] ?? "";
    const own = servers.findLast(({ path }) => path === end);

    // The newest answer wins.
    return own === undefined
      ? (answers.findLast(
          ({ path, holding }) => url.endsWith(path) && request.body.includes(holding),
        ) ?? {
          status: 404,
        })
      : own.run(request);
  };

  const reply = async (request: IncomingMessage, response: ServerResponse) => {
    asked.push(request.url?.split(`/accounts/${ACCOUNT}`)[1] ?? "");

    const body = await text(request);

    for (const { run } of hooks.filter(({ path }) => request.url?.endsWith(path))) {
      run();
    }

    const {
      status,
      result = null,
      message = "not found",
      raw,
    } = await answerTo(request.url ?? "", {
      method: request.method,
      authorization: request.headers.authorization,
      contentType: request.headers["content-type"],
      body,
    });

    const found = status === 200;

    response.writeHead(status, { "content-type": "application/json" });
    response.end(
      raw ??
        JSON.stringify({
          success: found,
          errors: found ? [] : [{ code: 10_000, message }],
          messages: [],
          result,
        }),
    );
  };

  const server = createServer((request, response) => {
    void reply(request, response);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = Schema.decodeUnknownSync(Port)(server.address());

  return {
    env: {
      CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${port}/client/v4`,
      CLOUDFLARE_API_TOKEN: "test-token",
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    },
    answer: (path, result, holding = "") => {
      answers.push({ path, result, holding, status: 200 });
    },
    fail: (path, status) => {
      answers.push({ path, result: null, holding: "", status });
    },
    serve: (path, run) => {
      servers.push({ path, run });
    },
    when: (path, run) => {
      hooks.push({ path, run });
    },
    asked: () => asked,
    reset: () => {
      answers.length = 0;
      asked.length = 0;
      servers.length = 0;
      hooks.length = 0;
    },
    stop: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
};
