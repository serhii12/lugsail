import { expect, it } from "vite-plus/test";

import { createPageUser } from "../../src/client/page-user.ts";

it("sends a user ID that a header cannot hold as it is", async () => {
  const pageUser = createPageUser();
  const sent: Array<string | null> = [];

  pageUser.remember("Žofie\n");

  await pageUser.send((_input, init) => {
    sent.push(new Headers(init?.headers).get("x-page-user"));

    return Promise.resolve(new Response());
  })("/a");

  expect(sent).toEqual(["%C5%BDofie%0A"]);
});
