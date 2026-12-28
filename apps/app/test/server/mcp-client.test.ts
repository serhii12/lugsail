// The official client, which starts with nothing but the origin. It talks to the app and to a fake
// sign-in provider in this process, and never to the network.
import {
  Client,
  type OAuthClientProvider,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import type { Rows } from "../../src/server/business/tenants/internal/stores/memory.ts";
import { CLIENT, PROVIDER } from "../support/idp.ts";
import { APP_ORIGIN, memoryServices, signToken, testApp, testEnv } from "../support/server.ts";

const REDIRECT = "https://agents.example/callback";

const { issuer } = PROVIDER;

// What the client learns at the provider, and the tokens that it gives.
const discovery = {
  issuer,
  authorization_endpoint: new URL("/authorize", issuer).href,
  token_endpoint: new URL("/token", issuer).href,
  response_types_supported: ["code"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
};

const setUp = () => {
  const rows: Rows = { tenants: new Map(), members: new Map(), events: [] };

  const app = createApp({
    ...testApp().dependencies,
    services: memoryServices(undefined, undefined, rows),
  });

  const asked: string[] = [];
  // Each page of the provider that the client sent the person to.
  const pages: URL[] = [];

  const giveToken = async (form: URLSearchParams) => {
    const scope = pages.at(-1)?.searchParams.get("scope") ?? "";
    const audience = form.get("resource") ?? "none";

    return Response.json({
      access_token: await signToken("ana", { audience, claims: { scope } }),
      token_type: "Bearer",
      scope,
    });
  };

  const fetcher = async (address: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(address);

    if (url.origin === APP_ORIGIN) {
      asked.push(`${init?.method ?? "GET"} ${url.pathname}`);

      return app.request(url.href, init, testEnv());
    }

    if (url.origin !== new URL(issuer).origin) {
      throw new Error(`The client asked ${url.origin}`);
    }

    return url.pathname === "/token"
      ? giveToken(new URLSearchParams(await new Request(url, init).text()))
      : Response.json(discovery);
  };

  let known: StoredOAuthClientInformation = { client_id: CLIENT };
  let held: StoredOAuthTokens | undefined;
  let verifier = "";

  const authProvider: OAuthClientProvider = {
    redirectUrl: REDIRECT,
    clientMetadata: { redirect_uris: [REDIRECT] },
    clientInformation: () => known,
    saveClientInformation: (client) => {
      known = client;
    },
    tokens: () => held,
    saveTokens: (tokens) => {
      held = tokens;
    },
    redirectToAuthorization: (url) => {
      pages.push(url);
    },
    saveCodeVerifier: (code) => {
      verifier = code;
    },
    codeVerifier: () => verifier,
    sdkLogger: {},
  };

  const transport = new StreamableHTTPClientTransport(new URL("/mcp", APP_ORIGIN), {
    authProvider,
    fetch: fetcher,
  });

  return { transport, pages, asked, rows };
};

it.each([
  ["2025-11-25", "legacy"],
  ["2026-07-28", "auto"],
] as const)(
  "finds its way from the origin to a tenant, with the protocol of %s",
  async (version, mode) => {
    const { transport, pages, asked, rows } = setUp();
    const client = new Client({ name: "kite", version: "1" }, { versionNegotiation: { mode } });

    await client.connect(transport);
    expect(client.getNegotiatedProtocolVersion()).toBe(version);

    const { tools } = await client.listTools();

    expect(tools.map(({ name }) => name)).toContain("rename_tenant");

    // Nobody signed in yet. The action ran and found nothing.
    const order = await client.callTool({ name: "read_order", arguments: { id: "a".repeat(43) } });

    expect(order.isError).toBe(true);
    expect(JSON.stringify(order.content)).toContain("not-found");
    expect(pages).toEqual([]);

    const list = () => client.callTool({ name: "list_tenants", arguments: {} });

    await expect(list()).rejects.toThrow(UnauthorizedError);

    const door = `${APP_ORIGIN}/mcp`;
    const [page] = pages;

    expect(asked).toContain("GET /.well-known/oauth-protected-resource/mcp");
    expect(page?.origin).toBe(new URL(issuer).origin);
    expect(page?.searchParams.get("resource")).toBe(door);
    expect(page?.searchParams.get("scope")).toBe("read");

    await transport.finishAuth(new URLSearchParams({ code: "one" }));

    const mine = await list();

    expect(mine.structuredContent).toMatchObject({ tenants: [{ role: "owner", version: 1 }] });

    const [tenantId = ""] = rows.tenants.keys();

    const rename = () =>
      client.callTool({
        name: "rename_tenant",
        arguments: { tenantId, name: "Kites", version: 1 },
      });

    // The token may only read, so the client asks the person for more.
    await expect(rename()).rejects.toThrow(UnauthorizedError);
    expect(pages.at(-1)?.searchParams.get("scope")).toBe("read write");
    await transport.finishAuth(new URLSearchParams({ code: "two" }));

    expect((await rename()).structuredContent).toMatchObject({ name: "Kites", version: 2 });
    expect(rows.events.at(-1)).toMatchObject({ name: "tenant.renamed", agentClientId: CLIENT });
    await client.close();
  },
);
