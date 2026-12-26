import { describe, expect, it } from "vite-plus/test";

import type { Fetcher } from "../../src/client/api.ts";
import { sendPageUser } from "../../src/client/page-user.ts";

const recorder = () => {
  const sent: Array<Headers> = [];

  const fetcher: Fetcher = (_input, init) => {
    sent.push(new Headers(init?.headers));

    return Promise.resolve(new Response());
  };

  return { sent, fetcher };
};

describe("the user of a page", () => {
  it("is the first one that signed in here, and other headers stay", async () => {
    const { sent, fetcher } = recorder();
    let current: string | undefined;
    const send = sendPageUser(() => current, fetcher);

    await send("/a", { headers: { traceparent: "t" } });
    current = "ana";
    await send("/b");
    current = "raj";
    await send("/c", { headers: { traceparent: "t" } });

    expect(sent.map((headers) => headers.get("x-page-user"))).toEqual([null, "ana", "ana"]);
    expect(sent.map((headers) => headers.get("traceparent"))).toEqual(["t", null, "t"]);
  });

  it("may have a name that a header cannot hold", async () => {
    const { sent, fetcher } = recorder();

    await sendPageUser(() => "Žofie\n", fetcher)("/a");

    expect(sent[0]?.get("x-page-user")).toBe("%C5%BDofie%0A");
  });
});
