import type { WorkerConfig } from "cf/config";
import type { Layer } from "effect";

import type { Print } from "../hosting/cloudflare/cf.ts";
import type { Values } from "../hosting/deploy.ts";
import type { Mode } from "../hosting/modes.ts";
import type { OnDatabase } from "../hosting/operator.ts";
import type { AppServices } from "../src/server/app/services.ts";

// In four files, because the config, the Worker and the scripts must not load each other's code.
export interface CloudflareDatabase<Binding> {
  // In cloudflare/binding.ts.
  readonly databaseFor: (mode: Mode) => {
    readonly binding: NonNullable<WorkerConfig["env"]>[string];
    readonly worker: Pick<WorkerConfig, "compatibilityFlags" | "placement">;
  };
  // In cloudflare/secrets.ts, which imports no code: a rollback reads it, and must start while
  // other code is broken.
  readonly SECRETS: {
    readonly shell: ReadonlyArray<string>;
    readonly typed: ReadonlyArray<string>;
  };
  // In cloudflare/composition.ts.
  readonly liveServices: (env: { readonly DB: Binding }) => Layer.Layer<AppServices>;
  // In cloudflare/deploy.ts.
  readonly deployOf: (id: string) => DatabaseDeploy;
}

export interface Missing {
  readonly what: string;
  readonly fix: string;
}

export interface DatabaseState {
  // Never contains a secret.
  readonly problems: ReadonlyArray<string>;
  readonly notes: ReadonlyArray<string>;
  // Undefined when the database has them all.
  readonly migrateTo: string | undefined;
}

interface Maker {
  // The command asks for it and gives it to `make` in the values, under this name. No text may show
  // it.
  readonly secret?: { readonly name: string; readonly question: string };
  // Changes nothing.
  readonly look: (
    name: string,
    values: Values,
  ) => Promise<Pick<DatabaseState, "problems" | "notes">>;
  // Makes none when the name is taken, and takes none over.
  readonly make: (name: string, values: Values, print: Print) => Promise<string>;
}

export interface DatabaseDeploy {
  // A wrong ID is a problem, and not missing: a second one must not be made.
  readonly missing: Missing | undefined;
  // Undefined when only a person can make it.
  readonly maker?: Maker;
  // No text may show one.
  readonly secrets: ReadonlyArray<string>;
  // Changes nothing.
  readonly check: (values: Values) => Promise<DatabaseState>;
  // Its errors never contain a secret.
  readonly migrate: (values: Values, print: Print) => Promise<void>;
  readonly operator: (values: Values) => OnDatabase;
}
