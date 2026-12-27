import { createServer } from "node:http";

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

export interface CloudflareApi {
  // What `cf` needs to talk to this server and not to Cloudflare.
  readonly env: Readonly<Record<string, string>>;
  readonly answer: (path: string, result: Json) => void;
  // The end of each path that was asked for, after the ID of the account.
  readonly asked: () => ReadonlyArray<string>;
  readonly stop: () => Promise<void>;
}

// The real `cf` command calls this server, so its flags and output are part of the test.
export const startCloudflareApi = async (): Promise<CloudflareApi> => {
  const results = new Map<string, Json>();
  const asked: string[] = [];

  const server = createServer((request, response) => {
    asked.push(request.url?.split(`/accounts/${ACCOUNT}`)[1] ?? "");

    const path = [...results.keys()].find((known) => request.url?.endsWith(known) === true);
    const found = path !== undefined;

    response.writeHead(found ? 200 : 404, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        success: found,
        errors: found ? [] : [{ code: 10_000, message: "not found" }],
        messages: [],
        result: found ? results.get(path) : null,
      }),
    );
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
    answer: (path, result) => {
      results.set(path, result);
    },
    asked: () => asked,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
};
