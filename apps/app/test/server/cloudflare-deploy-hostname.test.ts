import { createServer } from "node:http";

import { Schema } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { checkHostname } from "../../hosting/cloudflare/deploy-hostname.ts";

const Port = Schema.Struct({ port: Schema.Number });

let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  stop = undefined;
});

// Resolves on every machine, so it stands for a hostname in use. A .invalid name never resolves.
const IN_USE = "localhost";
const FREE = "app.invalid";

const cloudflare = async (status: number, body: string) => {
  const asked: string[] = [];

  const server = createServer((request, response) => {
    asked.push(`${request.headers.authorization ?? ""} ${request.url ?? ""}`);
    response.writeHead(status, { "content-type": "application/json" }).end(body);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  stop = () => server.close();

  const { port } = Schema.decodeUnknownSync(Port)(server.address());

  return {
    asked,
    env: {
      CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${port}/client/v4`,
      CLOUDFLARE_API_TOKEN: "test-token",
      CLOUDFLARE_ACCOUNT_ID: "abc",
    },
  };
};

const domains = (...services: ReadonlyArray<string>) =>
  JSON.stringify({ success: true, result: services.map((service) => ({ service })) });

describe("the hostname of a deploy", () => {
  it("passes when it already belongs to this Worker, also while it answers", async () => {
    const { env, asked } = await cloudflare(200, domains("harbor"));

    expect(await checkHostname(IN_USE, "harbor", env)).toEqual({ problems: [], notes: [] });
    expect(asked).toEqual([
      "Bearer test-token /client/v4/accounts/abc/workers/domains?hostname=localhost",
    ]);
  });

  it("is refused when it belongs to another Worker", async () => {
    const { env } = await cloudflare(200, domains("shop"));

    expect(await checkHostname(FREE, "harbor", env)).toEqual({
      problems: [
        "app.invalid belongs to the Worker shop. A deploy would take it over. Choose a free hostname.",
      ],
      notes: [],
    });
  });

  it("is refused on a first deploy when something else answers there", async () => {
    const { env } = await cloudflare(200, domains());

    expect(await checkHostname(IN_USE, "harbor", env)).toEqual({
      problems: [
        "localhost has a DNS record already, and no Worker owns it. A deploy would replace what is there. Choose a free hostname.",
      ],
      notes: [],
    });
  });

  it("passes on a first deploy when it is free", async () => {
    const { env } = await cloudflare(200, domains());

    expect(await checkHostname(FREE, "harbor", env)).toEqual({ problems: [], notes: [] });
  });

  it.each([
    [403, "{}"],
    [200, "not json"],
  ])("leaves it to a person when Cloudflare answers %i %s", async (status, body) => {
    const { env } = await cloudflare(status, body);
    const { problems, notes } = await checkHostname(IN_USE, "harbor", env);

    expect(problems).toEqual([]);
    expect(notes).toEqual([
      "Not checked: whether localhost is in use. The API token cannot list the domains of Workers. A person must look at its DNS records before a first deploy.",
    ]);
  });

  it("names the outage, and not the token, when Cloudflare is down", async () => {
    const { env } = await cloudflare(503, "{}");

    expect(await checkHostname(IN_USE, "harbor", env)).toEqual({
      problems: [],
      notes: [expect.stringMatching(/^Not checked: .*Cloudflare answered HTTP 503\./u)],
    });
  });
});
