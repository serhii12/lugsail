// What each database adapter provides. The "#database/*" line in package.json picks one adapter
// for the Worker config, the Worker itself, the scripts and the browser tests.

export type LocalMode = "dev" | "e2e";

export type Mode = LocalMode | "production";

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
