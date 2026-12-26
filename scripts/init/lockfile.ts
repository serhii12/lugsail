const ENTRY = /^ {2}'?(@?[^@'\n]+@[^'\n]+?)'?:(?: \{\})?\n(?: {4}.*\n)*\n?/gmu;

const REFERENCE =
  /^ +'?([^':\n]+)'?:(?: |\n +specifier: .*\n +version: )'?([^'(\n]+)(\([^'\n]*)?'?$/gmu;

// Removes direct dependencies from pnpm-lock.yaml, and what only they needed, as pnpm does.
export const withoutPackages = (lockfile: string, names: ReadonlyArray<string>): string => {
  // The first document holds pnpm itself.
  const start = lockfile.lastIndexOf("\n---\n") + 1;
  const direct = `'?(?:${names.map((name) => RegExp.escape(name)).join("|")})'?`;
  const blocks = new RegExp(`^( {4}| {6})${direct}:\\n(?:\\1 {2}.*\\n)+`, "gmu");
  let lock = lockfile.slice(start).replaceAll(blocks, "");
  let before = "";

  while (before !== lock) {
    const used = new Set<string>();

    for (const [, name, version, peers = ""] of lock.matchAll(REFERENCE)) {
      // An alias names the whole package in place of the version.
      for (const key of [`${name}@${version}`, `${version}`]) {
        used.add(key).add(key + peers);
      }
    }

    before = lock;
    lock = lock.replaceAll(ENTRY, (entry, key: string) => (used.has(key) ? entry : ""));
  }

  return lockfile.slice(0, start) + lock;
};
