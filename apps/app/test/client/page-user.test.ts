import { expect, it } from "vite-plus/test";

import { createPageUser } from "../../src/client/page-user.ts";

it("adds a user ID that a header cannot hold as it is, and keeps the headers of a Request", async () => {
  const pageUser = createPageUser();
  const sent: Array<Headers> = [];

  pageUser.remember("Žofie\n");

  await pageUser.send((_input, init) => {
    sent.push(new Headers(init?.headers));

    return Promise.resolve(new Response());
  })(new Request("http://localhost/a", { headers: { "content-type": "application/json" } }));

  expect(sent[0]?.get("x-page-user")).toBe("%C5%BDofie%0A");
  expect(sent[0]?.get("content-type")).toBe("application/json");
});
