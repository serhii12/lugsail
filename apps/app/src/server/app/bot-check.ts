import { Option, Schema } from "effect";
import type { Context } from "hono";

import type { AppEnv } from "./env.ts";
import { type Fetcher, platformFetch } from "./oidc.ts";

// Says whether the browser behind a request passed a check against bots, for this one action.
export type BotCheck = (c: Context<AppEnv>, action: string) => Promise<boolean>;

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_TOKEN = 2_048;

type BotVerdict =
  | "passed"
  | "missing"
  | "refused"
  | "other-hostname"
  | "other-action"
  | "unreadable"
  | "unreachable";

const decodeAnswer = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      success: Schema.Boolean,
      "error-codes": Schema.optionalKey(Schema.Array(Schema.String)),
      hostname: Schema.optionalKey(Schema.String),
      action: Schema.optionalKey(Schema.String),
    }),
  ),
);

// Cloudflare Turnstile. When Cloudflare does not answer, the call is refused, because the action
// behind it costs money. A token works once: a page needs a new one for each new idempotency key.
export const turnstile =
  (fetcher: Fetcher = platformFetch): BotCheck =>
  async (c, action) => {
    const token = c.req.header("cf-turnstile-response") ?? "";
    const ip = c.req.header("cf-connecting-ip");

    if (token === "" || token.length > MAX_TOKEN) {
      c.var.event.set("bot_check", "missing" satisfies BotVerdict);

      return false;
    }

    const { hostname } = new URL(c.env.APP_ORIGIN);

    const verdictOf = async (response: Response): Promise<BotVerdict> => {
      const answer = Option.getOrNull(decodeAnswer(await response.text()));

      if (answer === null) {
        return "unreadable";
      }

      const errors = answer["error-codes"] ?? [];

      // An answer can say yes and name an error too. That is no yes.
      if (!answer.success || errors.length > 0) {
        c.var.event.set("bot_check_error", (errors[0] ?? "").slice(0, 64));

        return "refused";
      }

      if (!response.ok) {
        return "unreadable";
      }

      if (answer.hostname !== hostname) {
        return "other-hostname";
      }

      return answer.action === action ? "passed" : "other-action";
    };

    const verdict = await fetcher(VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: c.env.TURNSTILE_SECRET_KEY, response: token, remoteip: ip }),
      redirect: "manual",
      signal: AbortSignal.any([c.var.signal, AbortSignal.timeout(5_000)]),
    })
      .then(verdictOf)
      .catch((): BotVerdict => "unreachable");

    c.var.event.set("bot_check", verdict);

    return verdict === "passed";
  };
