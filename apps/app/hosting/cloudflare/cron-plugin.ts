import type { Plugin } from "vite-plus";

const EVERY_MS = 10_000;

// Local development never runs a cron trigger by itself, so jobs would wait forever.
export const cronPlugin = (): Plugin => ({
  name: "cron",
  apply: "serve",
  configureServer(server) {
    const timer = setInterval(() => {
      const [origin] = server.resolvedUrls?.local ?? [];

      if (origin !== undefined) {
        // It answers when the run ends. A run that fails says so in the log of the Worker.
        fetch(new URL("/cdn-cgi/local/scheduled", origin)).catch(() => undefined);
      }
    }, EVERY_MS);

    server.httpServer?.once("close", () => clearInterval(timer));
  },
});
