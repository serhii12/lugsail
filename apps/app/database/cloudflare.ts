// What a database adapter must also give when the app runs on Cloudflare.
import type { WorkerConfig } from "cf/config";
import type { Layer } from "effect";

import type { Mode } from "../hosting/modes.ts";
import type { AppServices } from "../src/server/app/services.ts";

// In three files, because the config, the Worker and the scripts must not load each other's code.
export interface CloudflareDatabase<Binding> {
  // cloudflare/binding.ts: names the database of a mode, and the Worker settings that this database
  // needs.
  readonly databaseFor: (mode: Mode) => {
    readonly binding: NonNullable<WorkerConfig["env"]>[string];
    readonly worker: Pick<WorkerConfig, "compatibilityFlags" | "placement">;
  };
  // cloudflare/composition.ts: gives one request its stores and its readiness check, all on this database.
  readonly liveServices: (env: { readonly DB: Binding }) => Layer.Layer<AppServices>;
  // cloudflare/deploy.ts: what the pipeline runs before a deploy.
  readonly deploy: DatabaseDeploy;
}

export interface DatabaseDeploy {
  // Applies new migrations to the production database.
  readonly migrate: () => Promise<void>;
  // What must be fixed before a deploy, one plain sentence each. Never contains a secret.
  readonly deployProblems: (env: NodeJS.ProcessEnv) => Promise<ReadonlyArray<string>>;
}
