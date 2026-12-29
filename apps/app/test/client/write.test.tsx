import { onlineManager } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { LONGEST_REQUEST_MS } from "../../src/server/app/deadline.ts";
import { eventually } from "./harness.tsx";
import { held, lost, openWritePage, says, type Way } from "./write-page.tsx";

let page: Awaited<ReturnType<typeof openWritePage>>;

beforeEach(async () => {
  page = await openWritePage();
});

afterEach(() => {
  page.unmount();
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

describe("one thing that the person means to do", () => {
  it("is one request for two fast submits, and shows that it is on its way", async () => {
    const { way, letGo } = held();

    page.ways.push(way);
    await page.click("Make", 2);
    await page.ends("pending");
    await page.click("Make");
    await letGo();
    await page.ends("saved");

    expect(page.keys).toHaveLength(1);
    expect(await page.namesOnServer()).toEqual(["Acme"]);
    expect(page.listed()).toContain("Acme");
  });

  it("gets a new key each time", async () => {
    await page.click("Make");
    await page.ends("saved");
    await page.click("Make");
    // The status cannot tell the second end from the first. The list has a personal one too.
    await eventually(() => expect(page.listed()).toHaveLength(3));

    expect(new Set(page.keys).size).toBe(2);
    expect(page.keys).not.toContain(null);
    expect(await page.namesOnServer()).toEqual(["Acme", "Acme"]);
  });
});

describe("a write that may have happened", () => {
  it.each<[string, Way]>([
    ["the answer is lost", lost],
    ["it takes too long", () => Promise.reject(new DOMException("Too long", "TimeoutError"))],
    ["the server breaks", says(500, "internal")],
    ["a proxy answers", () => Promise.resolve(new Response("Not here", { status: 404 }))],
    [
      "a proxy answers 200 with a page of its own",
      () =>
        Promise.resolve(
          new Response("<p>Sign in to this network</p>", {
            headers: { "content-type": "text/html" },
          }),
        ),
    ],
    ["the first call still runs", says(409, "idempotency-key-in-use")],
    ["there were too many calls", says(429, "rate-limited")],
  ])("is sent again with the same key when %s", async (_case, way) => {
    page.ways.push(way);
    await page.click("Make");
    await page.ends("unsure");
    await page.click("Again", 2);
    await page.ends("saved");

    expect(page.keys).toHaveLength(2);
    expect(new Set(page.keys).size).toBe(1);
    expect(await page.namesOnServer()).toEqual(["Acme"]);
  });

  it("stays the only one until it ends, also for a submit before the next render", async () => {
    page.ways.push(lost, lost);

    const { submit } = await page.keep();

    await act(async () => {
      await submit(page.input);
      await submit(page.input);
    });
    await page.ends("unsure");
    await page.click("Make");

    expect(page.said()[0]).toBe("unsure");
    expect(page.keys).toHaveLength(1);
    expect(await page.namesOnServer()).toEqual(["Acme"]);
  });

  it("is over after a good retry, also for a retry that the page kept", async () => {
    page.ways.push(lost);
    await page.click("Make");
    await page.ends("unsure");

    const { retry } = await page.keep();

    await page.click("Again");
    await page.ends("saved");

    const reads = page.reading.count;

    await act(() => retry());

    expect(page.keys).toHaveLength(2);
    expect(page.reading.count).toBe(reads);
  });

  it("sends what it sent first, also when the page changed its input", async () => {
    page.ways.push(lost);
    await page.click("Make");
    await page.ends("unsure");
    page.input.name = "Other";
    await page.click("Again");
    await page.ends("saved");

    expect(await page.namesOnServer()).toEqual(["Acme"]);
  });

  it("shows nothing of the last try while the next one is on its way", async () => {
    const { way, letGo } = held();

    page.ways.push(lost, way);
    await page.click("Make");
    await page.ends("unsure");
    expect(page.said()[1]).toBe("Failed to fetch");

    await page.click("Again");
    await page.ends("pending");
    expect(page.said()).toEqual(["pending", "", "", ""]);

    await letGo();
    await page.ends("saved");
  });

  it("loads the data again when the retry is refused", async () => {
    page.ways.push(lost, says(403, "forbidden"));
    await page.click("Make");
    await page.ends("unsure");
    expect(page.listed()).not.toContain("Acme");

    const { retry } = await page.keep();

    await act(() => retry());
    await page.ends("refused");
    expect(page.listed()).toContain("Acme");
    expect(page.saved).not.toHaveBeenCalled();
  });

  it("ends by itself, later than the server does", async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);

    page.ways.push(
      (_reach, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    await page.click("Make");
    await page.ends("pending");
    await act(async () => limit.abort(new DOMException("Too long", "TimeoutError")));
    await page.ends("unsure");

    expect(timeout.mock.lastCall?.[0]).toBeGreaterThan(LONGEST_REQUEST_MS);
  });

  it("is sent offline too, so that it fails now and does not go out later", async () => {
    onlineManager.setOnline(false);
    page.ways.push(() => Promise.reject(new TypeError("Failed to fetch")));
    await page.click("Make");
    await page.ends("unsure");

    expect(page.keys).toHaveLength(1);
  });
});

describe("a write that the server refuses", () => {
  it.each([
    [403, "forbidden"],
    [409, "already-member"],
    [422, "idempotency-key-reused"],
  ])("with %s %s is not sent again, and the next submit has a new key", async (status, code) => {
    const readsBefore = page.reading.count;

    page.ways.push(says(status, code));

    const { ended } = await page.start();

    await act(() => ended);
    await page.ends("refused");
    expect(page.said()[1]).toContain(code);
    expect(page.reading.count).toBe(readsBefore);
    expect(page.saved).not.toHaveBeenCalled();

    await page.click("Again");
    expect(page.keys).toHaveLength(1);

    await page.click("Make");
    await page.ends("saved");
    expect(new Set(page.keys).size).toBe(2);
  });
});

describe("after a write that is saved", () => {
  it("hands over the answer of the server, once", async () => {
    await page.click("Make");
    await page.ends("saved");

    expect(page.said()).toEqual(["saved", "", "", "Acme"]);
    expect(page.saved.mock.calls).toEqual([
      [expect.objectContaining({ id: expect.any(String), name: "Acme" })],
    ]);
  });

  it("takes an empty 204 as saved", async () => {
    page.ways.push(() => Promise.resolve(new Response(null, { status: 204 })));
    await page.click("Make");
    await page.ends("saved");

    expect(page.saved).toHaveBeenCalledOnce();
  });

  it("shows nothing of it while the next one is on its way", async () => {
    const { way, letGo } = held();

    page.reading.fail = true;
    await page.click("Make");
    await page.ends("saved");
    page.ways.push(way);
    await page.click("Make");
    await page.ends("pending");
    expect(page.said()).toEqual(["pending", "", "", ""]);

    await letGo();
    await page.ends("saved");
  });

  it("stays saved and takes the next one when onSaved throws", async () => {
    const { submit } = await page.keep();

    page.saved.mockImplementationOnce(() => {
      throw new Error("A bug of the page");
    });
    await act(() => expect(submit(page.input)).rejects.toThrow("A bug of the page"));
    await page.ends("saved");

    await page.click("Make");
    await eventually(() => expect(page.saved).toHaveBeenCalledTimes(2));
    expect(page.keys).toHaveLength(2);
  });

  it("keeps a failed refresh apart from it", async () => {
    page.reading.fail = true;
    await page.click("Make");
    await page.ends("saved");

    expect(page.said()).toEqual(["saved", "", expect.stringContaining("503"), "Acme"]);
    expect(page.saved).toHaveBeenCalledOnce();

    await page.click("Again");
    expect(page.keys).toHaveLength(1);
    expect(await page.namesOnServer()).toEqual(["Acme"]);
  });
});

describe("a page whose user changed", () => {
  it.each<[string, Way]>([
    ["a good answer", (reach) => reach()],
    ["a failure", lost],
  ])("drops %s that comes late", async (_case, answer) => {
    const { way, letGo } = held();

    page.ways.push(async (reach, signal) => {
      await way(reach, signal);

      return answer(reach, signal);
    });

    const { ended } = await page.start();

    await page.ends("pending");

    const readsBefore = page.reading.count;

    await page.changeUser();
    expect(page.pageUser.hasChanged()).toBe(true);

    await letGo();
    // Not the status: it is "idle" as soon as the user changes, while the write still runs.
    await act(() => ended);

    expect(page.said()).toEqual(["idle", "", "", ""]);
    expect(page.reading.count).toBe(readsBefore);
    expect(page.saved).not.toHaveBeenCalled();
  });

  it("does not go on when the change comes during the refresh", async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const readsBefore = page.reading.count;

    page.reading.held = promise;
    await page.click("Make");
    await eventually(() => expect(page.reading.count).toBeGreaterThan(readsBefore));
    await page.changeUser();
    await act(async () => resolve());
    await page.ends("idle");

    expect(page.saved).not.toHaveBeenCalled();
  });

  it("does not go on when the change comes after the last answer", async () => {
    // The library waits for this between the end of the write and the page.
    page.queryClient.getMutationCache().config.onSuccess = page.nextUser;

    const { ended } = await page.start();

    await act(() => ended);

    expect(page.pageUser.hasChanged()).toBe(true);
    expect(page.saved).not.toHaveBeenCalled();
    expect(await page.namesOnServer()).toEqual(["Acme"]);
  });

  it("shows nothing of what was saved before", async () => {
    await page.click("Make");
    await page.ends("saved");
    await page.changeUser();

    expect(page.said()).toEqual(["idle", "", "", ""]);
  });

  it("sends nothing more", async () => {
    await page.changeUser();
    await page.click("Make");

    expect(page.keys).toEqual([]);
  });
});
