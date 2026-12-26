import { expect, it } from "vite-plus/test";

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
