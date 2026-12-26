import { afterEach, expect, it, vi } from "vite-plus/test";

import { reportEvent } from "../../src/client/telemetry.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reports an event without the session, and gives up when the server does not answer", () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());

  vi.stubGlobal("fetch", send);
  reportEvent("page_viewed", "/_app/home");

  expect(send).toHaveBeenCalledExactlyOnceWith(
    "/api/events/named",
    expect.objectContaining({ credentials: "omit", signal: expect.any(AbortSignal) }),
  );
});
