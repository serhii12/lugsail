// app: the MCP door, where an agent calls the actions as tools. POST /mcp takes one JSON-RPC message,
// and each tool call goes through the same gate as a call to /api. Nothing here says who may do what:
// the door reads the token and the arguments, and words what the gate answers.
//
// It speaks the protocol of 2026-07-28 and the one of 2025, and keeps nothing between two requests.
import {
  type CallToolResult,
  createMcpHandler,
  McpServer,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import { Effect, Option, Predicate, Schema } from "effect";
import type { Context, Hono } from "hono";

import { execute, noInput, type Refused, type WireSchema } from "../business/action/action.ts";
import type { IdempotencyStore } from "../business/idempotency/idempotency.ts";
import type { PaymentRequired } from "../business/payments/payments.ts";
import { classifyFailure } from "../foundation/failure.ts";
import { addressLimit, publicLimit } from "./areas.ts";
import { validJson, validQuery } from "./decode.ts";
import type { AppEnv } from "./env.ts";
import type { Manifest } from "./manifest.ts";
import { askForScope, askForToken, readToken, serveMetadata } from "./mcp-token.ts";
import { readArguments, type Tool, toolsOf, unpaidAnswer } from "./mcp-tools.ts";
import { middleware } from "./middleware/known.ts";
import { placeIn } from "./middleware/membership.ts";
import type { About } from "./openapi.ts";
import { askedIn, problems, sendProblem } from "./problem.ts";
import { noteDenied, refusalOf, STATUS } from "./refusals.ts";
import { runAction } from "./run-effect.ts";
import type { Services } from "./services.ts";
import type { SignInMethods } from "./shell.ts";

// Every method that the door answers. The SDK knows more, such as a stream that never ends.
const METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "notifications/initialized",
  // There is nothing to stop, because each request is on its own. The client only needs no error.
  "notifications/cancelled",
  "ping",
  "server/discover",
  "tools/list",
  "tools/call",
]);

const INSTRUCTIONS = [
  "Each tool is one action of the app. It acts for the person who signed in.",
  "A tool with tenantId works in that one tenant.",
  "Make a new random UUID as idempotencyKey for each new call. Send the same key again only to retry that call.",
  "An error is JSON with a code. The address in its type says what the code means.",
].join("\n");

const AnyJson = Schema.declare((_value): _value is Schema.Json => true);

const JsonObject = Schema.Record(Schema.String, AnyJson);

type JsonObject = typeof JsonObject.Type;

const Message = Schema.Union([JsonObject, Schema.Array(AnyJson)]);

type Message = typeof Message.Type;

const isBatch = (message: Message): message is ReadonlyArray<Schema.Json> => Array.isArray(message);

const readObject = Schema.decodeUnknownSync(JsonObject);

const readJson = Schema.decodeUnknownSync(AnyJson);

// What the SDK answers with. A notification gets no message at all.
const decodeAnswer = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))),
      error: Schema.Struct({ code: Schema.Int, data: Schema.optionalKey(AnyJson) }),
    }),
  ),
);

type Id = string | number | null;

const INVALID_REQUEST = -32_600;
const METHOD_NOT_FOUND = -32_601;
const UNSUPPORTED_VERSION = -32_022;

const ERRORS: ReadonlyMap<number, string> = new Map([
  [-32_700, "The body is not valid JSON."],
  [INVALID_REQUEST, "The body must be one JSON-RPC message."],
  [METHOD_NOT_FOUND, "The server does not have this method."],
  [-32_602, "The parameters are wrong. tools/list has each tool."],
  [-32_603, "Something broke on the server."],
  [-32_020, "The headers and the body do not say the same."],
  [UNSUPPORTED_VERSION, "The server does not speak this version of the protocol."],
]);

const errorAnswer = (
  c: Context<AppEnv>,
  status: number,
  { code, id = null, data }: { code: number; id?: Id | undefined; data?: Schema.Json },
): Response => {
  c.var.event.set("mcp_code", code);

  const message = ERRORS.get(code) ?? "The server refused the message.";

  return Response.json({ jsonrpc: "2.0", id, error: { code, message, data } }, { status });
};

// A client of 2025 gets its one message as a stream of events. Each one is a line of its own.
const messageIn = (text: string): string =>
  text
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice("data: ".length) ?? text;

// The answer of the SDK, read to its end: the database closes when this request does. The text of an
// error is ours, because the one of the SDK can repeat what the caller sent.
const finish = async (c: Context<AppEnv>, answer: Response): Promise<Response> => {
  const { status } = answer;
  const text = messageIn(await answer.text());
  const failed = Option.getOrNull(decodeAnswer(text));

  if (failed === null) {
    return text === ""
      ? new Response(null, { status })
      : new Response(text, { status, headers: { "Content-Type": "application/json" } });
  }

  const { id, error } = failed;

  // The protocol wants the versions of the server here. A client picks one of them.
  return errorAnswer(c, status, {
    id,
    code: error.code,
    ...(error.code === UNSUPPORTED_VERSION && error.data !== undefined && { data: error.data }),
  });
};

// What a tool call ends with: a result for the model, or an answer of HTTP for its client.
type Outcome = CallToolResult | Response;

const textOf = (text: string) => [{ type: "text" as const, text }];

const resultOf = ({ outputSchema }: Tool, output: Schema.Json): CallToolResult => ({
  content: textOf(JSON.stringify(output)),
  ...(outputSchema !== undefined && { structuredContent: readObject(output) }),
});

// Only a missing token and a missing scope are answers of HTTP, because the client itself can fix those.
// Everything else is for the model to read.
const refusedAs = (c: Context<AppEnv>, { run }: Tool, refused: Refused): Outcome => {
  noteDenied(c, refused);

  const { status, body, needs, retryAfterSeconds } = refusalOf(refused, run, askedIn(c));

  if (status === STATUS.unauthenticated) {
    return sendProblem(c, status, body, askForToken(c, run.readOnly ? "read" : "write"));
  }

  if (needs !== null) {
    return sendProblem(c, status, body, askForScope(c, needs));
  }

  c.var.event.set("error_type", body.code);

  return {
    isError: true,
    content: textOf(
      JSON.stringify({ ...body, ...(retryAfterSeconds !== null && { retryAfterSeconds }) }),
    ),
  };
};

const callTool = async (c: Context<AppEnv>, tool: Tool, sent: JsonObject): Promise<Outcome> => {
  const { ready, findRole, readOnly } = tool.run;
  const { input, tenantId, idempotencyKey } = readArguments(tool.run, sent);
  const user = c.var.principal ?? null;

  c.set("holdsKey", idempotencyKey !== null);
  c.var.event.set("action", tool.name);

  const membership = findRole === null ? null : await placeIn(c, findRole, tenantId);

  const run: Effect.Effect<unknown, Refused | PaymentRequired, Services | IdempotencyStore> =
    execute(
      ready,
      {
        caller: { door: "mcp", user, membership },
        readOnly,
        idempotencyKey,
        passesBotCheck: Effect.promise(
          () => c.var.botCheck?.(c, tool.name) ?? Promise.resolve(true),
        ),
        payment: null,
        deadline: c.var.deadline,
      },
      input,
    );

  return runAction(
    c,
    run.pipe(
      Effect.map((output): Outcome => resultOf(tool, readJson(output))),
      Effect.catchTags({
        PaymentRequired: ({ ask }) =>
          Effect.sync((): Outcome => {
            c.var.event.set("error_type", "payment-required");

            return resultOf(tool, unpaidAnswer(ask));
          }),
        Refused: (refused) => Effect.sync(() => refusedAs(c, tool, refused)),
      }),
    ),
  );
};

// Shows a schema to the client and checks nothing: only the gate does, so that both doors refuse the same
// things with the same codes.
const shown = (schema: WireSchema): StandardSchemaWithJSON => ({
  "~standard": {
    version: 1,
    vendor: "gate",
    jsonSchema: { input: () => ({ ...schema }), output: () => ({ ...schema }) },
    validate: (value) => ({ value }),
  },
});

// What the SDK says can hold what the caller sent.
const SILENT = { debug: () => undefined, warn: () => undefined };

type Use = (tool: Tool, sent: JsonObject) => Promise<CallToolResult>;

// One for each request, as the SDK wants it.
const serverOf = (version: string, name: string, tools: ReadonlyArray<Tool>, use: Use) => {
  const server = new McpServer(
    { name, version },
    {
      capabilities: { tools: { listChanged: false } },
      instructions: INSTRUCTIONS,
      // The list is the same for every caller until the next deploy.
      cacheHints: { "tools/list": { ttlMs: 300_000, cacheScope: "public" } },
      logger: SILENT,
    },
  );

  for (const tool of tools) {
    const { description, inputSchema, outputSchema, annotations } = tool;

    server.registerTool(
      tool.name,
      {
        description,
        annotations,
        inputSchema: shown(inputSchema),
        ...(outputSchema !== undefined && { outputSchema: shown(outputSchema) }),
      },
      (sent) => use(tool, readObject(sent)),
    );
  }

  return server;
};

// Stands for an answer that the SDK cannot give. Only an error may come without the output of its tool.
const NOTHING: CallToolResult = { isError: true, content: [] };

const serveMessage = async (
  c: Context<AppEnv>,
  tools: ReadonlyArray<Tool>,
  { name }: About,
  message: JsonObject,
): Promise<Response> => {
  // The SDK would put the message of a defect into its answer, and has no way to answer with a challenge.
  // So both wait here until it is done.
  let instead: Response | undefined;
  let broken: Error | undefined;

  const use: Use = async (tool, sent) => {
    try {
      const outcome = await callTool(c, tool, sent);

      if (!(outcome instanceof Response)) {
        return outcome;
      }

      instead = outcome;
    } catch (error) {
      broken = error instanceof Error ? error : new Error("The tool failed");
    }

    return NOTHING;
  };

  const handler = createMcpHandler(() => serverOf(c.env.VERSION.id, name, tools, use), {
    legacy: "stateless",
    responseMode: "json",
    keepAliveMs: 0,
    logger: SILENT,
    onerror: (error) => c.var.event.set("mcp_error", classifyFailure(error).name),
  });

  try {
    const answer = await finish(c, await handler.fetch(c.req.raw, { parsedBody: message }));

    if (broken !== undefined) {
      throw broken;
    }

    return instead ?? answer;
  } finally {
    await handler.close();
  }
};

// A page of another site must not call the door from the browser of a person.
const refuseOtherOrigins = middleware(async (c, next) => {
  const origin = c.req.header("origin");

  return origin === undefined || origin === c.env.APP_ORIGIN ? next() : problems.forbidden(c);
});

const idOf = ({ id }: JsonObject): Id =>
  Predicate.isString(id) || Predicate.isNumber(id) ? id : null;

// Mounts the door on the app, with one tool for each action of the manifest. With sign-in on, it also
// says where to get a token.
export const mcpDoor = (
  app: Hono<AppEnv>,
  manifest: Manifest,
  about: About,
  signIn: SignInMethods | null,
): void => {
  const tools = toolsOf(manifest);

  if (signIn !== null) {
    serveMetadata(app);
  }

  // A client of 2025 may ask for a stream, or end a session. There is neither.
  app.on(["GET", "DELETE"], "/mcp", publicLimit, (c) => c.body(null, 405, { Allow: "POST" }));

  app.post(
    "/mcp",
    addressLimit,
    refuseOtherOrigins,
    // Nothing goes there, and a token least of all.
    validQuery(noInput),
    // Before the message, so that a stranger with a bad token only costs the check of it, and always
    // learns that the token is what is wrong.
    readToken(signIn),
    publicLimit,
    validJson(Message),
    async (c) => {
      const message = c.req.valid("json");

      if (isBatch(message)) {
        return errorAnswer(c, 400, { code: INVALID_REQUEST });
      }

      const { method } = message;
      const isKnown = Predicate.isString(method) && METHODS.has(method);
      const header = c.req.header("mcp-method") ?? method;

      c.var.event.set("mcp_method", isKnown ? method : "other");

      // The SDK refuses a header that says something else than the body.
      return Predicate.isString(method) && !isKnown && header === method
        ? errorAnswer(c, 404, { code: METHOD_NOT_FOUND, id: idOf(message) })
        : serveMessage(c, tools, about, message);
    },
  );
};
