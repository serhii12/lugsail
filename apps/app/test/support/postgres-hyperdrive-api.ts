import { createServer } from "node:http";

import { Schema } from "effect";

const Port = Schema.Struct({ port: Schema.Number });

interface HyperdriveConfig {
  readonly id: string;
  readonly name: string;
  readonly origin: {
    readonly scheme: string;
    readonly host?: string;
    readonly port?: number;
    readonly database: string;
    readonly user: string;
  };
  readonly caching: { readonly disabled?: boolean };
}

export interface CloudflareApi {
  // What `cf` needs to talk to this server and not to Cloudflare.
  readonly env: Readonly<Record<string, string>>;
  readonly answer: (path: string, result: HyperdriveConfig) => void;
  readonly stop: () => Promise<void>;
}

// The real `cf` command calls this server, so its flags and output are part of the test.
export const startCloudflareApi = async (): Promise<CloudflareApi> => {
  const results = new Map<string, HyperdriveConfig>();

  const server = createServer((request, response) => {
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
      CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    },
    answer: (path, result) => {
      results.set(path, result);
    },
    stop: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
};
