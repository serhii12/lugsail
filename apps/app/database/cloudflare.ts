// What a database adapter must also give when the app runs on Cloudflare.
import type { WorkerConfig } from "cf/config";
import type { Layer } from "effect";

import type { Print } from "../hosting/cloudflare/cf.ts";
import type { Values } from "../hosting/deploy.ts";
import type { Mode } from "../hosting/modes.ts";
import type { OnDatabase } from "../hosting/operator.ts";
import type { AppServices } from "../src/server/app/services.ts";

// In four files, because the config, the Worker and the scripts must not load each other's code.
export interface CloudflareDatabase<Binding> {
  // cloudflare/binding.ts: names the database of a mode, and the Worker settings that this database
  // needs.
  readonly databaseFor: (mode: Mode) => {
    readonly binding: NonNullable<WorkerConfig["env"]>[string];
    readonly worker: Pick<WorkerConfig, "compatibilityFlags" | "placement">;
  };
  // cloudflare/secrets.ts: the names of its values that no text may show. A rollback reads them, and must
  // start while other code is broken. So this file imports no code.
  readonly SECRETS: {
    // What a command takes from the shell.
    readonly shell: ReadonlyArray<string>;
    // What only a person types.
    readonly typed: ReadonlyArray<string>;
  };
  // cloudflare/composition.ts: gives one request its stores and its readiness check, all on this database.
  readonly liveServices: (env: { readonly DB: Binding }) => Layer.Layer<AppServices>;
  // cloudflare/deploy.ts: what a release does with the production database, or its pool, of this ID.
  readonly deployOf: (id: string) => DatabaseDeploy;
}

export interface Missing {
  // The thing in plain words, for a person.
  readonly what: string;
  // One sentence that says how a person makes it.
  readonly fix: string;
}

export interface DatabaseState {
  // What must be fixed before a deploy, one plain sentence each. Never contains a secret.
  readonly problems: ReadonlyArray<string>;
  // What nobody could check.
  readonly notes: ReadonlyArray<string>;
  // The newest migration, or undefined when the database has them all.
  readonly migrateTo: string | undefined;
}

// Makes the production database. The name is the one of the Worker.
interface Maker {
  // What only a person knows, such as a password. The command asks for it after the yes, shows nothing of
  // what they type, and gives it to `make` in the values, under this name. No text may show it.
  readonly secret?: { readonly name: string; readonly question: string };
  // What stands in the way, such as a database that has the name already. Changes nothing.
  readonly look: (
    name: string,
    values: Values,
  ) => Promise<Pick<DatabaseState, "problems" | "notes">>;
  // Makes one, and writes its ID to made.json. It makes none when the name is taken, and takes none
  // over. Says what a person does next. What `cf` says goes to `print`.
  readonly make: (name: string, values: Values, print: Print) => Promise<string>;
}

export interface DatabaseDeploy {
  // What nobody made yet. A wrong ID is a problem, and not missing: a second one must not be made.
  readonly missing: Missing | undefined;
  // Undefined when only a person can make it.
  readonly maker?: Maker;
  // The values that it takes from the shell. No text may show one.
  readonly secrets: ReadonlyArray<string>;
  // Changes nothing, and prints nothing.
  readonly check: (values: Values) => Promise<DatabaseState>;
  // Applies new migrations to the production database. What it says goes to `print`. Its errors never
  // contain a secret.
  readonly migrate: (values: Values, print: Print) => Promise<void>;
  // The way of `vp run operator` to the production database. Connects to nothing until a program runs.
  readonly operator: (values: Values) => OnDatabase;
}
