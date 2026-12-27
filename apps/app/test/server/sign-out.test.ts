import { expect, it } from "vite-plus/test";

import type { HostEnv } from "../../hosting/host.ts";
import { createApp } from "../../src/server/app/app.ts";
import { requestsTo } from "../support/requests.ts";
import { testApp } from "../support/server.ts";

const setup = () => {
  const { dependencies, idp } = testApp();

  return requestsTo(createApp(dependencies), idp);
};

it("ends every session of the caller, in each browser, and nobody else's", async () => {
  const { send, signedIn } = setup();
  const laptop = await signedIn("ana", "session");
  const phone = await signedIn("ana", "session");
  const other = await signedIn("raj", "session");

  const statusOf = async (headers: Readonly<Record<string, string>>) =>
    (await send("/api/v1/me", { headers })).status;

  expect(await Promise.all([laptop, phone, other].map(statusOf))).toEqual([200, 200, 200]);

  const ended = await send("/api/v1/sessions", { method: "DELETE", headers: laptop });

  expect(ended.status).toBe(204);
  expect(ended.headers.get("clear-site-data")).toBe('"storage"');
  expect(await Promise.all([laptop, phone, other].map(statusOf))).toEqual([401, 401, 200]);
});

const oncePerKey = (): Pick<HostEnv, "AUTH_LIMITER"> => {
  const seen = new Set<string>();

  return {
    AUTH_LIMITER: {
      limit: ({ key }) => Promise.resolve({ success: seen.size < seen.add(key).size }),
    },
  };
};

it.each(["/auth/login", "/auth/callback?state=x"])(
  "does not count %s from inside another page, so that it cannot stop a sign-in",
  async (path) => {
    const { send } = setup();
    const env = oncePerKey();
    const image = { "sec-fetch-dest": "image", "sec-fetch-site": "cross-site" };

    expect((await send(path, { env, headers: image })).status).toBe(403);
    expect((await send("/auth/login", { env })).status).toBe(302);
    expect((await send(path, { env })).status).toBe(429);
  },
);

it("can sign out when the sign-ins are used up, also after another site tried", async () => {
  const { send, signedIn, idOf } = setup();
  const env = oncePerKey();
  const headers = await signedIn("ana", "session");
  const form = new URLSearchParams({ "page-user": await idOf("ana") }).toString();

  const signOut = (site: string) =>
    send("/auth/logout", {
      method: "POST",
      env,
      form,
      headers: {
        ...headers,
        "content-type": "application/x-www-form-urlencoded",
        "sec-fetch-site": site,
      },
    });

  await send("/auth/login", { env });
  expect((await send("/auth/login", { env })).status).toBe(429);

  expect((await signOut("cross-site")).status).toBe(403);
  expect((await signOut("same-origin")).status).toBe(303);
  expect((await signOut("same-origin")).status).toBe(429);
  expect((await send("/api/v1/me", { headers })).status).toBe(401);
});
