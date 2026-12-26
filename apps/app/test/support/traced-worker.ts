import type { ServicesFactory } from "../../src/server/app/services.ts";
import { tracedApp } from "./traced-app.ts";

const refuse = () => {
  throw new Error("The platform refuses");
};

// Cloudflare's tracing, as it is or failing.
const tracingFor = (mode: string | null, tracing: Tracing): Tracing =>
  mode === null
    ? tracing
    : new Proxy(tracing, {
        get: (target, name) =>
          mode === "no-active-span" && name === "startSpan"
            ? target.startSpan.bind(target)
            : refuse,
      });

export const tracedWorker = (services: ServicesFactory): ExportedHandler<Env> => {
  const app = tracedApp({
    services,
    callOut: async () => {
      await fetch("https://other.test/answer");
    },
  });

  return {
    fetch: (request, env, ctx) => {
      const context = {
        waitUntil: (work: Promise<void>) => {
          ctx.waitUntil(work);
        },
        passThroughOnException: () => {
          ctx.passThroughOnException();
        },
        props: ctx.props,
        tracing: tracingFor(request.headers.get("x-tracing"), ctx.tracing),
      };

      return app.fetch(request, env, context);
    },
  };
};
