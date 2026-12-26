import { describe, expect, it } from "vite-plus/test";

import { sendPageUser } from "../../src/client/page-user.ts";
import { codeOf, setup } from "../support/boards-client.ts";
import { TENANT } from "../support/calls.ts";

const board = `/api/v1/tenants/${TENANT}/board`;

const rename = (page: string | null) => ({
  method: "PUT",
  json: { name: "New" },
  headers: page === null ? {} : { "x-page-user": page },
});

describe("a page of one user with the session of another", () => {
  it.each([
    ["mia", 409],
    ["olga", 200],
    [null, 200],
  ])("may not write when the page belongs to %s: %i", async (page, status) => {
    const { send, signedIn, runs } = setup();
    const sent = rename(page);

    const response = await send(board, {
      ...sent,
      headers: { ...sent.headers, ...(await signedIn("olga", "session")) },
    });

    expect(response.status).toBe(status);
    expect(runs.rename).toBe(status === 200 ? 1 : 0);
  });

  it("gets the code session-changed, and may still read", async () => {
    const { send, signedIn } = setup();
    const headers = { "x-page-user": "mia", ...(await signedIn("olga", "session")) };

    expect(await codeOf(await send(board, { ...rename("mia"), headers }))).toBe("session-changed");
    expect((await send("/api/v1/boards", { headers })).status).toBe(200);
  });

  it("is what the client sends", async () => {
    const { send, signedIn } = setup();
    const session = await signedIn("olga", "session");

    const fromPageOf = (user: string) =>
      sendPageUser(
        () => user,
        (_input, init) =>
          send(board, {
            method: "PUT",
            json: { name: "New" },
            headers: { ...session, ...Object.fromEntries(new Headers(init?.headers)) },
          }),
      )("/ignored");

    expect((await fromPageOf("mia")).status).toBe(409);
    expect((await fromPageOf("olga")).status).toBe(200);
  });
});
