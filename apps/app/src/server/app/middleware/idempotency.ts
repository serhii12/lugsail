// app: Idempotency-Key for requests that must not run twice.
//
// The first request claims the key and runs. Its response is saved. A retry with the same
// key and the same request gets the saved response and runs nothing. A retry while the
// first request still runs gets 409. The same key with a different request gets 422.
// A 5xx frees the key, so the client can retry.
import { Effect } from "effect";
import type { Context, MiddlewareHandler } from "hono";

import type { UserId } from "../../business/auth/principal.ts";
import { IdempotencyStore } from "../../business/idempotency/store.ts";
import { sha256Hex } from "../../foundation/crypto.ts";
import type { AppEnv } from "../env.ts";
import { problem } from "../problem.ts";
import { type LayerFactory, runEffect, UntrustedFailure } from "../run-effect.ts";

// Printable ASCII, 8 to 255 characters. A UUID fits.
const KEY_FORMAT = /^[!-~]{8,255}$/u;

const userOf = (c: Context<AppEnv>): UserId => {
  const principal = c.var.principal;

  if (principal === undefined) {
    throw new UntrustedFailure("Idempotency check reached without a principal");
  }

  return principal.userId;
};

// The method, the path and the exact body. A different body under the same key is refused.
const fingerprintOf = async (c: Context<AppEnv>): Promise<string> =>
  sha256Hex(`${c.req.method} ${c.req.path}\n${await c.req.text()}`);

export const idempotent =
  (layers: LayerFactory): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const key = c.req.header("idempotency-key");

    if (key === undefined || !KEY_FORMAT.test(key)) {
      return problem(c, {
        status: 400,
        type: "idempotency-key-required",
        title: "Send an Idempotency-Key header",
        detail: "Use 8 to 255 printable ASCII characters, such as a UUID. Reuse it on a retry.",
      });
    }

    const userId = userOf(c);
    const fingerprint = await fingerprintOf(c);

    const claim = await runEffect(
      c,
      layers,
      IdempotencyStore.use((store) => store.claim(userId, key, fingerprint, Date.now())),
    );

    c.var.event.set("idempotency", claim.state);

    if (claim.state === "replay") {
      return new Response(claim.body, {
        status: claim.status,
        headers: { "Content-Type": "application/json", "Idempotent-Replayed": "true" },
      });
    }

    if (claim.state === "in-progress") {
      return problem(c, {
        status: 409,
        type: "idempotency-key-in-use",
        title: "A request with this Idempotency-Key is still running",
        headers: { "Retry-After": "1" },
      });
    }

    if (claim.state === "mismatch") {
      return problem(c, {
        status: 422,
        type: "idempotency-key-reused",
        title: "This Idempotency-Key was used for a different request",
      });
    }

    await next();

    // Hono turns a thrown error into the onError response and sets c.error.
    const failed = c.error !== undefined || c.res.status >= 500;

    // Save the response for a retry, or free the key after a failure.
    return runEffect(
      c,
      layers,
      IdempotencyStore.use((store) =>
        failed
          ? store.release(userId, key)
          : Effect.promise(() => c.res.clone().text()).pipe(
              Effect.flatMap((body) => store.complete(userId, key, c.res.status, body)),
            ),
      ),
    );
  };
