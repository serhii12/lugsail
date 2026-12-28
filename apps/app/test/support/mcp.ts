// Sends one message to the MCP door, as a client of each of the two protocols writes it.
import { Schema } from "effect";

import { jsonOf } from "./http.ts";
import type { requestsTo, Sent } from "./requests.ts";
import { signToken } from "./server.ts";

export type Era = "2025" | "2026";

export const ERAS = ["2025", "2026"] as const;

type Json = Schema.Json;

type Params = Readonly<Record<string, Json>>;

const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "harbor", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

const ACCEPT = { accept: "application/json, text/event-stream" };

export const messageOf = (method: string, params: Params = {}, era: Era = "2026") => {
  const { name } = params;

  return era === "2025"
    ? {
        headers: { ...ACCEPT, "mcp-protocol-version": "2025-11-25" },
        json: { jsonrpc: "2.0", id: 1, method, params },
      }
    : {
        headers: {
          ...ACCEPT,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
          ...(Schema.is(Schema.String)(name) && { "mcp-name": name }),
        },
        json: { jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } },
      };
};

// The same to a program that really runs.
export const postTo = (origin: string | URL, method: string, params?: Params, era?: Era) => {
  const { headers, json } = messageOf(method, params, era);

  return fetch(new URL("/mcp", origin), {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(json),
  });
};

interface Options extends Pick<Sent, "headers" | "env"> {
  readonly era?: Era;
}

export const mcpTo = (send: ReturnType<typeof requestsTo>["send"]) => {
  const post = (
    method: string,
    params: Params = {},
    { era, headers = {}, env = {} }: Options = {},
  ) => {
    const message = messageOf(method, params, era);

    return send("/mcp", {
      method: "POST",
      json: message.json,
      headers: { ...message.headers, ...headers },
      env,
    });
  };

  const call = (tool: string, input: Params = {}, options: Options = {}) =>
    post("tools/call", { name: tool, arguments: input }, options);

  return { post, call };
};

interface ToolResult {
  readonly result: {
    readonly isError?: boolean;
    readonly structuredContent?: Json;
    readonly content: ReadonlyArray<{ readonly text: string }>;
  };
}

// What a model reads: the status of HTTP, whether it is an error, and the one text as JSON.
export const readResult = async (response: Response) => {
  const { result } = await jsonOf<ToolResult>(response);
  const [first, ...others] = result.content;

  if (first === undefined || others.length > 0) {
    throw new Error("A tool gives one text");
  }

  return {
    status: response.status,
    isError: result.isError ?? false,
    value: JSON.parse(first.text),
    structured: result.structuredContent,
  };
};

// A token for the door, and not for the API.
export const tokenFor = async (
  user: string,
  origin: string,
  claims: Readonly<Record<string, Json | undefined>> = {},
) => ({
  authorization: `Bearer ${await signToken(user, { audience: `${origin}/mcp`, claims })}`,
});
