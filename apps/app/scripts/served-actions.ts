import { Predicate } from "effect";
import { Hono } from "hono";

import type { AppEnv } from "../src/server/app/env.ts";
import type { PaymentsHost } from "../src/server/app/services.ts";
import type { SignInMethods } from "../src/server/app/shell.ts";

// Only the routes are read here: no token is checked and no provider is called.
const NO_SIGN_IN: SignInMethods = {
  resolveKey: () => {
    throw new Error("The map script checks no token.");
  },
  identityProvider: () => {
    throw new Error("The map script calls no provider.");
  },
};

const NO_PAYMENTS: PaymentsHost = {
  layer: () => {
    throw new Error("The map script takes no payment.");
  },
  webhook: new Hono<AppEnv>(),
};

// Keys in order, so that a change of order is not a change of the contract.
type Json =
  | boolean
  | number
  | string
  | null
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json };

const sortKeys = (_key: string, held: Json) =>
  Predicate.isObject(held) && !Array.isArray(held)
    ? Object.fromEntries(Object.entries(held).toSorted(([a], [b]) => (a < b ? -1 : 1)))
    : held;

interface Served {
  // The text of docs/actions.json.
  readonly json: string;
  // "GET /api/v1/tenants", by the name of the action.
  readonly routes: ReadonlyMap<string, string>;
  // The actions and the jobs that an app with payments off does not have.
  readonly onlyForSales: ReadonlyArray<string>;
}

// The actions as the API serves them, with sign-in and payments on, so the files never depend on a setting.
// The routes load the whole business. Only the app's own folder loads them, so that a test folder
// keeps a registry of its own actions.
export const loadServed = async (): Promise<Served> => {
  const [{ manifestOf }, { actionApi }, { saleJobs }] = await Promise.all([
    import("../src/server/app/manifest.ts"),
    import("../src/server/app/routes/actions.ts"),
    import("../src/server/business/orders/ready.ts"),
  ]);

  const manifestWith = (payments: PaymentsHost | null) =>
    manifestOf(new Hono<AppEnv>().route("/api", actionApi({ signIn: NO_SIGN_IN, payments })));

  const manifest = manifestWith(NO_PAYMENTS);
  const always = new Set(manifestWith(null).actions.map(({ name }) => name));

  return {
    json: `${JSON.stringify({ actions: manifest.actions }, sortKeys, 2)}\n`,
    routes: new Map(
      manifest.actions.map(({ name, route }) => [name, `${route.method} ${route.path}`]),
    ),
    onlyForSales: [...manifest.actions, ...saleJobs.map(({ job }) => job)].flatMap(({ name }) =>
      always.has(name) ? [] : [name],
    ),
  };
};
