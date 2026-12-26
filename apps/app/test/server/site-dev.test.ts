import { createServer, type Server } from "node:http";

import stylex from "@stylexjs/unplugin/vite";
import { Schema } from "effect";
import { createServer as createVite, type ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { APP_DIR } from "../../scripts/site-input.ts";
import { sitePlugin } from "../../scripts/site-plugin.ts";

const Port = Schema.Struct({ port: Schema.Finite });

let vite: ViteDevServer;
let http: Server;

beforeAll(async () => {
  vite = await createVite({
    root: APP_DIR,
    configFile: false,
    mode: "e2e",
    appType: "custom",
    logLevel: "error",
    plugins: [sitePlugin("e2e"), stylex({ runtimeInjection: false })],
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, ws: false, watch: null },
  });
  http = createServer(vite.middlewares);
  await new Promise<void>((resolve) => {
    http.listen(0, "127.0.0.1", resolve);
  });
}, 60_000);

afterAll(async () => {
  http.close();
  await vite.close();
});

it.each(["GET", "HEAD"])(
  "the dev server sends %s to the one address of a page, with its query string",
  async (method) => {
    const { port } = Schema.decodeUnknownSync(Port)(http.address());

    const { status, headers } = await fetch(`http://127.0.0.1:${port}/es?from=mail`, {
      method,
      redirect: "manual",
    });

    expect([status, headers.get("location")]).toEqual([307, "/es/?from=mail"]);
  },
  60_000,
);
