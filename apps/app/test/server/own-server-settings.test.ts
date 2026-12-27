import { describe, expect, it } from "vite-plus/test";

import { envFor, readSettings, SECRETS } from "../../hosting/own-server/env.ts";

const files = { fetch: () => Promise.resolve(new Response()) };

const envWith = (environment: Readonly<Record<string, string>>) =>
  envFor(readSettings({ DATABASE_URL: "postgres://none", ...environment }), "production", files);

describe("the environment of the own server", () => {
  it("needs only a database, so the test of the image can start it", () => {
    const env = envWith({});

    expect(SECRETS.map((name) => env[name])).toEqual(SECRETS.map(() => undefined));
  });

  it.each(SECRETS)("gives %s to the app", (name) => {
    expect(envWith({ [name]: "marked" })[name]).toBe("marked");
    expect(envWith({ [name]: " " })[name]).toBeUndefined();
  });
});
