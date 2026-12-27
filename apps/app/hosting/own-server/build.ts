import { rmSync } from "node:fs";
import { join } from "node:path";

import { getRequestListener } from "@hono/node-server";
import { createRunnableDevEnvironment, isRunnableDevEnvironment, type ViteDevServer } from "vite";
import type { Plugin } from "vite-plus";

import { appUrl } from "../../database/postgres/local.ts";
import { migrationFiles } from "../../database/postgres/migrations.ts";
import { addressIn } from "../addresses.ts";
import type { Host } from "../host.ts";
import type { Mode } from "../modes.ts";
import { isServerAddress } from "../serving.ts";
import type * as devModule from "./dev.ts";

const OUTPUT = "dist/app";

interface Running {
  readonly module: typeof devModule;
  readonly opened: ReturnType<typeof devModule.openLocalServer>;
}

// Runs the server in the process of Vite, made new after a change to its code.
const serveInDev = (server: ViteDevServer): void => {
  const environment = server.environments["server"];

  if (environment === undefined || !isRunnableDevEnvironment(environment)) {
    throw new Error("The dev server has no environment for the server.");
  }

  let running: Running | undefined;

  const current = async () => {
    const module = await environment.runner.import<typeof devModule>("/hosting/own-server/dev.ts");

    if (running?.module !== module) {
      void running?.opened.close();
      running = { module, opened: module.openLocalServer() };
    }

    return running.opened;
  };

  const listener = getRequestListener(
    async (request, { incoming }) =>
      (await current()).answer(request, incoming.socket.remoteAddress),
    {
      errorHandler: (error) => {
        server.config.logger.error(error instanceof Error ? (error.stack ?? "") : String(error));

        return new Response("The server does not start. Its error is in the terminal.", {
          status: 500,
        });
      },
    },
  );

  server.middlewares.use((request, response, next) => {
    if (isServerAddress(addressIn(`http://localhost${request.url ?? "/"}`))) {
      void listener(request, response);
    } else {
      next();
    }
  });
};

const serverPlugin = (mode: Mode): Plugin => ({
  name: "own-server",
  config: (_config, { command }) => ({
    environments: {
      client: { build: { outDir: `${OUTPUT}/client` } },
      server: {
        consumer: "server",
        // The build is one file with everything in it, so the image needs no node_modules. In dev, Node
        // loads the packages itself, because Vite cannot run those that are not ES modules.
        resolve: { noExternal: command === "build" ? true : [] },
        dev: { createEnvironment: (name, config) => createRunnableDevEnvironment(name, config) },
        build: {
          outDir: OUTPUT,
          // It would remove the files of the client.
          emptyOutDir: false,
          copyPublicDir: false,
          manifest: false,
          target: "node26",
          rollupOptions: {
            input: {
              main: `hosting/own-server/${mode === "production" ? "entry" : "e2e-entry"}.ts`,
            },
            output: { entryFileNames: "[name].js", codeSplitting: false },
          },
        },
      },
    },
  }),
  async buildApp(builder) {
    rmSync(join(builder.config.root, OUTPUT), { recursive: true, force: true });

    await builder.build(builder.environments["client"]!);
    await builder.build(builder.environments["server"]!);
  },
  generateBundle() {
    if (this.environment.name !== "server") {
      return;
    }

    for (const { name, sql } of migrationFiles()) {
      this.emitFile({ type: "asset", fileName: `migrations/${name}`, source: sql });
    }
  },
  configureServer: serveInDev,
});

export const host: Host = {
  // The server reads the rules itself.
  filesFor: () => new Map(),
  pluginsFor: (mode) => [serverPlugin(mode)],
  output: { client: `${OUTPUT}/client`, server: OUTPUT },
  startCommand: (port) =>
    `PORT=${port} DATABASE_URL='${appUrl("lugsail_e2e")}' node ${OUTPUT}/main.js serve`,
};
