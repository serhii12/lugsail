// Everything a database adapter must give. The "#database/*" line in package.json picks one adapter
// for the Worker config, the Worker itself, the scripts and the browser tests.
import type { D1Binding, HyperdriveBinding, WorkerConfig } from "cf/config";
import type { Layer } from "effect";

import type { Services } from "../src/server/app/services.ts";

export type LocalMode = "dev" | "e2e";

export type Mode = LocalMode | "production";

// In three files, because the config, the Worker and the scripts must not load each other's code.
export interface DatabaseAdapter<Binding> {
  // binding.ts: names the database of a mode, and the Worker settings that this database needs.
  readonly databaseFor: (mode: Mode) => {
    readonly binding: D1Binding | HyperdriveBinding;
    readonly worker: Pick<WorkerConfig, "compatibilityFlags" | "placement">;
  };
  // composition.ts: gives one request its stores and its readiness check, all on this database.
  readonly liveServices: (env: { readonly DB: Binding }) => Layer.Layer<Services>;
  // tooling.ts: what the command-line scripts run.
  readonly tooling: DatabaseTooling;
}

export interface DatabaseTooling {
  // Makes the local database ready. In e2e mode it starts empty each time.
  readonly prepare: (mode: LocalMode) => Promise<void>;
  // Applies new migrations to the production database.
  readonly migrate: () => Promise<void>;
  // What must be fixed before a deploy, one plain sentence each. Never contains a secret.
  readonly deployProblems: (env: NodeJS.ProcessEnv) => Promise<ReadonlyArray<string>>;
}

// Vite and the scripts must use the same folder.
export const localStatePath = (mode: LocalMode): string => `.cloudflare/state/${mode}`;
