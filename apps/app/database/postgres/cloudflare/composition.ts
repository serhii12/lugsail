import { postgresClient } from "../../../src/server/foundation/postgres.ts";
import type { CloudflareDatabase } from "../../cloudflare.ts";
import { servicesOn } from "../composition.ts";

// One connection for each request, because a Worker cannot share a socket between requests.
export const liveServices: CloudflareDatabase<Hyperdrive>["liveServices"] = (env) =>
  servicesOn(postgresClient(env.DB.connectionString));
