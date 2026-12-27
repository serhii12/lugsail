// The app and its files behind one function, and the jobs, with one pool of database connections.
import { Layer, ManagedRuntime } from "effect";

import { servicesOn } from "../../database/postgres/composition.ts";
import { createJobRunner } from "../../src/server/app/jobs.ts";
import type { EmailFactory, PaymentsHost, Services } from "../../src/server/app/services.ts";
import type { AppDependencies } from "../../src/server/app/shell.ts";
import type { ReadyJob } from "../../src/server/business/jobs/jobs.ts";
import type { OwnServerTracing } from "../../src/server/foundation/own-server-tracing.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import type { HostEnv } from "../host.ts";
import type { Mode } from "../modes.ts";
import { isServerAddress } from "../serving.ts";
import { addressIn } from "./address-in.ts";
import { addressOf } from "./caller-address.ts";
import { envFor, type OwnServerEnv, type ServerSettings } from "./env.ts";
import { serverJobs } from "./jobs.ts";

const MAX_CONNECTIONS = 10;

type HostDependencies = Pick<
  AppDependencies<OwnServerEnv>,
  "services" | "email" | "payments" | "wakeJobs" | "tracing" | "callerAddress"
>;

// What differs between production and the local modes.
export interface Program {
  readonly mode: Mode;
  // What the local modes set in place of the environment, for requests and for jobs.
  readonly env?: Partial<HostEnv>;
  // Null for an app that sends no mail.
  readonly email: EmailFactory | null;
  // Null for an app that sells nothing.
  readonly payments: PaymentsHost | null;
  readonly jobs: ReadonlyArray<ReadyJob<Services>>;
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

  const host = {
    services: () => shared,
    email: program.email,
    payments: program.payments,
    tracing,
  };

  const env = { ...envFor(settings, program.mode, files), ...program.env };

  const jobs = serverJobs({
    run: createJobRunner(host, program.jobs),
    env: { ...env, PEER: undefined },
    inTrace: (work) => (tracing === null ? work() : tracing.inWork("jobs", work)),
  });

  const app = program.appOn({
    ...host,
    wakeJobs: jobs.wake,
    callerAddress: (request, { PEER }) =>
      addressOf(request.headers.get("x-forwarded-for") ?? undefined, PEER),
  });

  return {
    // `peer` is the address of the other end of the connection.
    answer: async (request: Request, peer: string | undefined): Promise<Response> => {
      if (!isServerAddress(addressIn(request.url))) {
        return files.fetch(request);
      }

      const answer = async () => app.fetch(request, { ...env, PEER: peer });

      return tracing === null ? answer() : tracing.inRequest(request.method, answer);
    },
    startJobs: jobs.start,
    finishJobs: jobs.finish,
    close: async () => {
      await jobs.close();
      await tracing?.close();
      await services.dispose();
    },
  };
};
