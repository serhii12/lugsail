import { expect, it } from "vite-plus/test";

import { rightsFor } from "../../hosting/cloudflare/token-rights.ts";

const ACCOUNT = "com.cloudflare.api.account";
const ZONE = "com.cloudflare.api.account.zone";

// The token can replace the app, so each right in it is a decision.
it.each([
  // The type of the database binding, and what that database adds.
  // only: d1
  ["d1", { name: "D1 Write", scope: ACCOUNT }],
  // end
  // only: postgres
  ["hyperdrive", { name: "Hyperdrive Read", scope: ACCOUNT }],
  // end
])("gives the deploy token these rights and no other, with the binding %s", (binding, right) => {
  expect(rightsFor(binding)).toEqual([
    { name: "Workers Scripts Write", scope: ACCOUNT },
    { name: "Workers Routes Write", scope: ZONE },
    right,
  ]);
});

it("knows no rights for another database", () => {
  expect(rightsFor("text")).toBeUndefined();
});
