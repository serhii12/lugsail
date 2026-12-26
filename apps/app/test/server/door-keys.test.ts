import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { codeOf, setup } from "../support/boards-client.ts";
import type { Plans } from "../support/boards.ts";
import { TENANT } from "../support/calls.ts";

const board = `/api/v1/tenants/${TENANT}/board`;

// Sends as the owner in a browser, always with the same key.
const owner = async (plans?: Plans) => {
  const { runs, send, signedIn } = setup(plans);
  const headers = { ...(await signedIn("olga", "session")), "idempotency-key": "retry-key-0001" };

  return {
    runs,
    rename: () => send(board, { method: "PUT", json: { name: "New" }, headers }),
    remove: () => send(`${board}/delete`, { method: "POST", json: {}, headers }),
  };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("a retry over HTTP", () => {
  it("is refused while the first request still runs", async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();

    const { rename } = await owner({
      renaming: () => {
        entered.resolve();

        return Effect.promise(() => gate.promise);
      },
    });

    const first = rename();

    await entered.promise;

    const second = await rename();

    gate.resolve();

    expect(second.status).toBe(409);
    expect(await codeOf(second)).toBe("idempotency-key-in-use");
    expect((await first).status).toBe(200);
  });

  it("gets an empty answer again, and nothing runs", async () => {
    const { remove, runs } = await owner();

    for (const response of [await remove(), await remove()]) {
      expect(response.status).toBe(204);
      expect(response.headers.get("content-type")).toBeNull();
    }

    expect(runs.delete).toBe(1);
  });

  it("does not run again right after a crash, and hears when it may", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });

    const { rename, runs } = await owner({ renaming: () => Effect.die(new Error("hunter2")) });

    const first = await rename();

    expect(first.status).toBe(500);
    expect(await first.text()).not.toContain("hunter2");

    vi.setSystemTime(Date.now() + 12_500);

    const second = await rename();

    expect(second.status).toBe(409);
    expect(second.headers.get("retry-after")).toBe("18");
    expect(runs.rename).toBe(1);
  });
});
