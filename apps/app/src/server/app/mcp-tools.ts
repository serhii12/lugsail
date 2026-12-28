// app: the tools of the MCP door. Each action of the manifest is one tool, with its own name and its own
// schemas. The door adds only what an HTTP call has outside of its input: the tenant and the key.
import { Predicate, type Schema } from "effect";

import { keyPatternOf, type WireSchema, wireSchemaOf } from "../business/action/action.ts";
import type { Ask } from "../business/payments/payments.ts";
import { TenantId } from "../foundation/ids.ts";
import type { ListedAction, Manifest, Runnable } from "./manifest.ts";
import { STATUS } from "./refusals.ts";

type JsonObject = Readonly<Record<string, Schema.Json>>;

export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: WireSchema;
  // Undefined for an answer that is no object. Such an answer is only text.
  readonly outputSchema: WireSchema | undefined;
  // Hints for the client. They grant nothing.
  readonly annotations: { readonly readOnlyHint?: true; readonly idempotentHint?: true };
  readonly run: Runnable;
}

const descriptionOf = ({ does, confirm, price }: ListedAction): string =>
  [
    does,
    ...(confirm ? ["Needs a person in the app."] : []),
    ...(price === null
      ? []
      : [
          `Costs ${price.amount} ${price.currency}, in the smallest unit.`,
          "Until it is paid, the answer has payAt. Give that link only to the person who pays, and do not open it. After that, make the same call with the same idempotencyKey.",
        ]),
  ].join(" ");

const TENANT: WireSchema = { ...wireSchemaOf(TenantId), description: "The tenant to work in." };

const inputSchemaOf = (action: ListedAction, { findRole, readOnly }: Runnable): WireSchema => {
  const { input, once, allowed } = action;

  const key: WireSchema = {
    type: "string",
    pattern: keyPatternOf(allowed).source,
    description: "A new key for each new call. The same key again only retries that call.",
  };

  return {
    ...input,
    properties: {
      ...input.properties,
      ...(findRole !== null && { tenantId: TENANT }),
      ...(!readOnly && { idempotencyKey: key }),
    },
    required: [
      ...(input.required ?? []),
      ...(findRole === null ? [] : ["tenantId"]),
      ...(once ? ["idempotencyKey"] : []),
    ],
  };
};

// The answer to a call that is not paid yet. It is no error, because clients log the text of an error,
// and whoever has the link may see the order. The ID of the order is left out for the same reason.
export const unpaidAnswer = ({ pay, payAt }: Ask) => ({
  status: STATUS["payment-required"],
  code: "payment-required" as const,
  payment: { pay, payAt },
});

const UNPAID: WireSchema = {
  type: "object",
  required: ["status", "code", "payment"],
  properties: {
    status: { const: STATUS["payment-required"] },
    code: { const: "payment-required" },
    payment: {
      type: "object",
      required: ["pay", "payAt"],
      properties: { pay: { const: "checkout" }, payAt: { type: "string", format: "uri" } },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};

const outputSchemaOf = ({ output, price }: ListedAction): WireSchema | undefined => {
  if (output.type !== "object") {
    return undefined;
  }

  if (price === null) {
    return output;
  }

  const { $defs = {}, ...sold } = output;

  // A client of 2025 takes only an object at the root. The SDK puts any other schema inside of one.
  return { type: "object", oneOf: [sold, UNPAID], $defs };
};

// Every action of the contract, in its order.
export const toolsOf = ({ actions, runs }: Manifest): ReadonlyArray<Tool> =>
  actions.flatMap((action) => {
    const run = runs.get(action.name);

    return run === undefined
      ? []
      : [
          {
            name: action.name,
            description: descriptionOf(action),
            inputSchema: inputSchemaOf(action, run),
            outputSchema: outputSchemaOf(action),
            annotations: {
              ...(run.readOnly && { readOnlyHint: true }),
              ...(action.once && { idempotentHint: true }),
            },
            run,
          },
        ];
  });

interface Given {
  readonly input: JsonObject;
  // As it was sent. Undefined when it is missing, or when the action asks for no role.
  readonly tenantId: Schema.Json | undefined;
  readonly idempotencyKey: string | null;
}

// A key that is no text becomes an empty one, which the gate refuses.
const keyOf = (sent: Schema.Json | undefined): string | null => {
  if (sent === undefined) {
    return null;
  }

  return Predicate.isString(sent) ? sent : "";
};

// Takes out what the door added. Everything else goes to the gate as it is, also a wrong field.
export const readArguments = ({ findRole, readOnly }: Runnable, sent: JsonObject): Given => {
  const added = new Set([
    ...(findRole === null ? [] : ["tenantId"]),
    ...(readOnly ? [] : ["idempotencyKey"]),
  ]);

  return {
    input: Object.fromEntries(Object.entries(sent).filter(([field]) => !added.has(field))),
    tenantId: added.has("tenantId") ? sent["tenantId"] : undefined,
    idempotencyKey: added.has("idempotencyKey") ? keyOf(sent["idempotencyKey"]) : null,
  };
};
