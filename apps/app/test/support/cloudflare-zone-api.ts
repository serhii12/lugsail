import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { Predicate, Schema } from "effect";

import type { EdgeRule } from "../../hosting/cloudflare/edge.ts";
import type { Bench, Fault, Start } from "../contracts/cloudflare-edge-zone.ts";

const ZONE_ID = "0123456789abcdef0123456789abcdef";
export const EDGE_TOKEN = "edge-token-of-a-person";

const RULESET = "ruleset-1";
const ENTRY_POINT = "/rulesets/phases/http_request_firewall_custom/entrypoint";

const Port = Schema.Struct({ port: Schema.Number });

const Sent = Schema.Record(Schema.String, Schema.Json);

const decodeSent = Schema.decodeUnknownSync(Schema.fromJsonString(Sent));

const decodeSentRules = Schema.decodeUnknownSync(Schema.Struct({ rules: Schema.Array(Sent) }));

type Raw = typeof Sent.Type;

export interface ZoneApi extends Bench {
  readonly env: Readonly<Record<string, string>>;
  readonly asked: () => ReadonlyArray<string>;
  readonly sent: () => ReadonlyArray<Raw>;
  readonly answerTo: (read: "zone" | "rules", status: number, body: string) => void;
  readonly stop: () => Promise<void>;
}

const FREE_ROOM = 5;

const PAID_ROOM = 20;

const REFUSING: ReadonlySet<Fault | undefined> = new Set([
  "refuses",
  "refuses-then-outage",
  "fills-up-and-refuses",
]);

const answer = (response: ServerResponse, status: number, result: Schema.Json, says = "") => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      success: status === 200,
      errors: says === "" ? [] : [{ code: 10_000, message: says }],
      messages: [],
      result,
    }),
  );
};

const decodeRef = Schema.decodeUnknownSync(Schema.Struct({ ref: Schema.String }));

const refOf = (rule: Raw): string => decodeRef(rule).ref;

const isEntryPoint = (body: Raw): boolean =>
  body["kind"] === "zone" && body["phase"] === "http_request_firewall_custom";

const statusFor = (fault: Fault | undefined, authorization = ""): number | undefined => {
  if (authorization !== `Bearer ${EDGE_TOKEN}` || fault === "denied") {
    return 403;
  }

  return fault === "outage" ? 503 : undefined;
};

const ofPerson = (made: string | EdgeRule): Raw =>
  Predicate.isString(made)
    ? { id: made, ref: made, description: made, action: "log", expression: "ssl", enabled: true }
    : {
        id: `id-${made.ref}`,
        ref: made.ref,
        description: made.does,
        action: made.kind,
        expression: made.when,
        enabled: true,
      };

export const startZoneApi = async ({
  name = "example.com",
  active = true,
  exists = true,
  paid = false,
  theirs = [],
}: Start): Promise<ZoneApi> => {
  const room = paid ? PAID_ROOM : FREE_ROOM;

  // Cloudflare gives each rule a ref of its own when nobody did.
  let rules: ReadonlyArray<Raw> = theirs.map(ofPerson);

  let isMade = theirs.length > 0;
  let fault: Fault | undefined;
  let writes = 0;
  let made = 0;
  const planned = new Map<string, { readonly status: number; readonly body: string }>();

  const zone = {
    id: ZONE_ID,
    name,
    status: active ? "active" : "pending",
    plan: { legacy_id: paid ? "pro" : "free" },
  };

  const asked: string[] = [];
  const sent: Raw[] = [];

  const newRule = (body: Raw): Raw => {
    made += 1;

    const id = `rule-${made}`;

    return { ...body, id, ref: fault === "drops-ref" ? id : (body["ref"] ?? id) };
  };

  const changed = (method: string, id: string, body: Raw): ReadonlyArray<Raw> | undefined => {
    if (method === "POST") {
      return [...rules, newRule(body)];
    }

    if (method === "PATCH") {
      return rules.map((rule) => (rule["id"] === id ? { ...body, id } : rule));
    }

    return method === "DELETE" ? rules.filter((rule) => rule["id"] !== id) : undefined;
  };

  const listAfter = (request: string, body: Raw): ReadonlyArray<Raw> | undefined => {
    const [method = "", path = ""] = request.split(" ");
    const id = path.split("/").at(-1) ?? "";

    if (request === "POST /rulesets" && !isMade && isEntryPoint(body)) {
      return decodeSentRules(body).rules.map(newRule);
    }

    return isMade && path.startsWith(`/rulesets/${RULESET}/rules`)
      ? changed(method, id, body)
      : undefined;
  };

  const isFilling = (): boolean =>
    fault === "fills-up" ||
    fault === "fills-up-and-refuses" ||
    (fault === "fills-up-later" && writes > 0);

  const letOthersIn = () => {
    const free = isFilling() ? Math.max(0, room - rules.length) : 0;
    const late = Array.from({ length: free }, (_, at) => ofPerson(`late-${at + 1}`));

    rules = [...rules, ...late];
    isMade ||= late.length > 0;
  };

  const refuse = (response: ServerResponse) => {
    if (fault === "refuses-then-outage") {
      fault = "outage";
    }

    answer(response, 400, null, `not valid, with ${EDGE_TOKEN}`);
  };

  const write = (request: string, body: Raw, response: ServerResponse) => {
    letOthersIn();

    const wanted = listAfter(request, body);

    if (wanted === undefined) {
      answer(response, 404, null, "not found");
    } else if (fault === "read-only") {
      answer(response, 403, null, "no right");
    } else if (REFUSING.has(fault)) {
      refuse(response);
    } else if (wanted.length > Math.max(room, rules.length)) {
      answer(response, 400, null, "too many rules");
    } else {
      writes += 1;
      isMade = true;
      rules = (fault === "moves-others" ? wanted.toReversed() : wanted).map((rule) =>
        Object.assign({}, rule, { version: String(writes), last_updated: `write ${writes}` }),
      );

      if (fault === "undoes-first" && rules.length === 3) {
        rules = rules.map((rule, index) =>
          index === 0 ? Object.assign({}, rule, { enabled: false }) : rule,
        );
      }

      if (fault === "lost-answer") {
        fault = undefined;
        response.destroy();
      } else {
        answer(response, 200, { id: RULESET, rules });
      }
    }
  };

  const read = (path: string, response: ServerResponse) => {
    const plan = planned.get(path);

    if (plan !== undefined) {
      response.writeHead(plan.status).end(plan.body);
    } else if (path === "" && exists) {
      answer(response, 200, zone);
    } else if (path === ENTRY_POINT && exists && isMade) {
      answer(response, 200, { id: RULESET, ...(rules.length === 0 ? undefined : { rules }) });
    } else {
      answer(response, 404, null, "not found");
    }
  };

  const reply = async (incoming: IncomingMessage, response: ServerResponse) => {
    const { method = "", url = "", headers } = incoming;
    const path = url.split(`/zones/${ZONE_ID}`)[1];
    const body = await text(incoming);

    asked.push(`${method} ${path ?? url}`);

    const status = statusFor(fault, headers.authorization);

    if (status !== undefined) {
      answer(response, status, null);
    } else if (fault === "garbage") {
      response.writeHead(200).end("<html>");
    } else if (method === "GET") {
      read(path ?? "/", response);
    } else {
      const parsed = body === "" ? {} : decodeSent(body);

      sent.push(parsed);
      write(`${method} ${path ?? ""}`, parsed, response);
    }
  };

  const server = createServer((request, response) => {
    void reply(request, response);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = Schema.decodeUnknownSync(Port)(server.address());

  const edit = (ref: string, change: Raw) => {
    rules = rules.map((rule) => (rule["ref"] === ref ? Object.assign({}, rule, change) : rule));
  };

  return {
    env: {
      CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${port}/client/v4`,
      CLOUDFLARE_EDGE_TOKEN: EDGE_TOKEN,
      CLOUDFLARE_ZONE_ID: ZONE_ID,
    },
    answerTo: (what, status, body) => {
      planned.set(what === "zone" ? "" : ENTRY_POINT, { status, body });
    },
    asked: () => asked,
    sent: () => sent,
    names: () => rules.map((rule) => refOf(rule)),
    // A write moves these two on every rule.
    texts: () =>
      rules.map((rule) => JSON.stringify({ ...rule, version: undefined, last_updated: undefined })),
    writes: () => writes,
    breakAt: (next) => {
      fault = next;
    },
    turnOff: (ref) => {
      edit(ref, { enabled: false });
    },
    rewrite: (ref) => {
      edit(ref, { expression: "ssl" });
    },
    stop: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
};
