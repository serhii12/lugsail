import type { Schema } from "effect";

import type { Ended, Io } from "../../scripts/cli.ts";
import { createApp } from "../../src/server/app/app.ts";
import { APP_ORIGIN, testDependencies, testEnv } from "./server.ts";

export const app = createApp(testDependencies());

export interface Sent {
  readonly method: string;
  readonly origin: string;
  readonly path: string;
  readonly headers: Headers;
}

// A fetch that sends each call to the app, and keeps a record of every request it sends.
export const sending =
  (sent: Sent[], to = app): Io["fetch"] =>
  async (url, init = {}) => {
    const headers = new Headers(init.headers);

    sent.push({ method: init.method ?? "GET", origin: url.origin, path: url.pathname, headers });

    return to.request(`${url.pathname}${url.search}`, { ...init, headers }, testEnv());
  };

export const ioFor = async (
  args: ReadonlyArray<string>,
  options: {
    readonly stdin?: string;
    readonly env?: Partial<Io["env"]>;
    readonly fetch?: Io["fetch"];
    readonly sent?: Sent[];
  } = {},
): Promise<Io> => ({
  args,
  env: {
    API_ORIGIN: APP_ORIGIN,
    API_TOKEN: undefined,
    API_IDEMPOTENCY_KEY: undefined,
    ...options.env,
  },
  stdin: async () => options.stdin ?? "",
  fetch: options.fetch ?? sending(options.sent ?? []),
});

export const codeOf = (ended: Ended) => JSON.parse(ended.stderr).code;

export const writesOf = (sent: ReadonlyArray<Sent>) =>
  sent.filter(({ method }) => method !== "GET");

export const ID = { name: "id", in: "path", required: true, schema: {}, "x-field": "item" };

interface Parts {
  readonly parameters?: ReadonlyArray<typeof ID | Omit<typeof ID, "x-field">>;
  readonly body?: Schema.Json;
  readonly output?: Schema.Json;
  readonly schemas?: Schema.Json;
}

const json = (schema: Schema.Json) => ({ content: { "application/json": { schema } } });

// A document with one action, at this path.
export const documentWith = (path: string, parts: Parts) => {
  const { parameters = [], body = {}, output = {}, schemas = {} } = parts;

  return {
    paths: {
      [path]: {
        put: {
          operationId: "tag_item",
          summary: "Tag an item.",
          security: [{ bearer: [] }],
          parameters,
          requestBody: json(body),
          responses: { "2XX": json(output) },
          "x-action": {
            allowed: "signed-in",
            confirm: false,
            once: false,
            costs: false,
            price: null,
            refuses: [{ code: "invalid-input", status: 422, text: "Wrong." }],
          },
        },
      },
    },
    components: { schemas },
  };
};
