// The app and its files behind one function, with one pool of database connections.
import { Layer, ManagedRuntime } from "effect";

import { servicesOn } from "../../database/postgres/composition.ts";
import type { EmailFactory } from "../../src/server/app/services.ts";
import type { AppDependencies } from "../../src/server/app/shell.ts";
import type { OwnServerTracing } from "../../src/server/foundation/own-server-tracing.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { addressIn } from "../addresses.ts";
import type { HostEnv } from "../host.ts";
import type { Mode } from "../modes.ts";
import { isServerAddress } from "../serving.ts";
import { addressOf } from "./caller-address.ts";
import { envFor, type OwnServerEnv, type ServerSettings } from "./env.ts";

const MAX_CONNECTIONS = 10;

type HostDependencies = Pick<
  AppDependencies<OwnServerEnv>,
  "services" | "email" | "tracing" | "callerAddress"
>;

// What differs between production and the local modes.
export interface Program {
  readonly mode: Mode;
  // Null for an app that sends no mail.
  readonly email: EmailFactory | null;
  readonly appOn: (host: HostDependencies) => {
    readonly fetch: (request: Request, env: OwnServerEnv) => Response | Promise<Response>;
  };
}

interface Parts {
  readonly program: Program;
  readonly settings: ServerSettings;
  readonly files: HostEnv["ASSETS"];
  // Null when nothing collects traces.
  readonly tracing: OwnServerTracing | null;
}

export const openServer = ({ program, settings, files, tracing }: Parts) => {
  const { databaseUrl, databaseCa } = settings;

  const services = ManagedRuntime.make(
    servicesOn(postgresClient(databaseUrl, { maxConnections: MAX_CONNECTIONS, ca: databaseCa })),
  );

  // Every request gets the same services. Its own runtime closes at its end, and these stay.
  const shared = Layer.effectContext(services.contextEffect);

  const app = program.appOn({
    services: () => shared,
    email: program.email,
    tracing,
    callerAddress: (request, { PEER }) =>
      addressOf(request.headers.get("x-forwarded-for") ?? undefined, PEER),
  });

  const env = envFor(settings, program.mode, files);

  return {
    // `peer` is the address of the other end of the connection.
    answer: async (request: Request, peer: string | undefined): Promise<Response> => {
      if (!isServerAddress(addressIn(request.url))) {
        return files.fetch(request);
      }

      const answer = async () => app.fetch(request, { ...env, PEER: peer });

      return tracing === null ? answer() : tracing.inRequest(request.method, answer);
    },
    close: async () => {
      await tracing?.close();
      await services.dispose();
    },
  };
};
