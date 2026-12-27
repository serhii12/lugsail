import { expect, it } from "vite-plus/test";

import { SERVING } from "../../hosting/serving.ts";
import { createApp } from "../../src/server/app/app.ts";
import { testDependencies, testEnv } from "../support/server.ts";

it("asks for HTTPS in the same words on a file and on an answer of the server", async () => {
  const answer = await createApp(testDependencies()).request("/api/health/live", {}, testEnv());
  const onFiles = SERVING.headers.get("/*")?.["Strict-Transport-Security"];

  expect(onFiles).toBe(answer.headers.get("strict-transport-security"));
  // A browser list that takes months to leave. Only the owner of a domain may ask for it.
  expect(onFiles).not.toContain("preload");
});
