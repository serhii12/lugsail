import { tracing } from "cloudflare:workers";

import type { ServicesFactory } from "../../src/server/app/services.ts";
import { cloudflareTracing } from "../../src/server/foundation/cloudflare-tracing.ts";
import { tracedApp } from "./traced-app.ts";

const refuse = () => {
  throw new Error("The platform refuses");
};

const refusesAll = new Proxy(tracing, { get: () => refuse });

const refusesToActivate = new Proxy(tracing, {
  get: (target, name) => (name === "startSpan" ? target.startSpan.bind(target) : refuse),
});

export const tracedWorker = (services: ServicesFactory): ExportedHandler<Env> => {
  const appWith = (platform?: Tracing) =>
    tracedApp({
      services,
      tracing: cloudflareTracing(platform),
      callOut: async () => {
        await fetch("https://other.test/answer");
      },
    });

  const apps = new Map([
    ["none", appWith(refusesAll)],
    ["no-active-span", appWith(refusesToActivate)],
  ]);

  const app = appWith();

  return {
    fetch: (request, env, ctx) =>
      (apps.get(request.headers.get("x-tracing") ?? "") ?? app).fetch(request, env, ctx),
  };
};
