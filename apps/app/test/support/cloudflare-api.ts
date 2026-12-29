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

interface Served {
  readonly status: number;
  readonly result?: Json;
  readonly message?: string;
  readonly raw?: string;
}

interface Asked {
  readonly method: string | undefined;
  readonly authorization: string | undefined;
  readonly contentType: string | undefined;
  readonly body: string;
}

export interface CloudflareApi {
  readonly env: Readonly<Record<string, string>>;
  // With `holding`, only for a request with that text in its body.
  readonly answer: (path: string, result: Json, holding?: string) => void;
  readonly fail: (path: string, status: number) => void;
  readonly serve: (path: string, run: (asked: Asked) => Promise<Served>) => void;
  readonly when: (path: string, run: () => void) => void;
  readonly asked: () => ReadonlyArray<string>;
  readonly reset: () => void;
  readonly stop: () => Promise<void>;
}

export const startCloudflareApi = async (): Promise<CloudflareApi> => {
  const answers: { path: string; result: Json; holding: string; status: number }[] = [];
  const asked: string[] = [];
  const servers: { path: string; run: (asked: Asked) => Promise<Served> }[] = [];
  const hooks: { path: string; run: () => void }[] = [];

  const answerTo = async (url: string, request: Asked): Promise<Served> => {
    const end = url.split(`/accounts/${ACCOUNT}`)[1] ?? "";
    const own = servers.findLast(({ path }) => path === end);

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
