import { afterEach, expect, it, vi } from "vite-plus/test";

// A page loads it as a script, so it exports nothing, and the compiler refuses a plain import.
const SCRIPT: string = "../../src/site/internal/view.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reports the view without the session, and gives up when the server does not answer", async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());

  vi.stubGlobal("fetch", send);
  await import(SCRIPT);

  expect(send).toHaveBeenCalledExactlyOnceWith(
    "/api/events/named",
    expect.objectContaining({ credentials: "omit", signal: expect.any(AbortSignal) }),
  );
});
