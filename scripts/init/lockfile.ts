const quoted = (text: string): string => `'?${RegExp.escape(text)}'?`;

// Removes direct dependencies from pnpm-lock.yaml, and what only they needed, as pnpm does.
export const withoutPackages = (lockfile: string, names: ReadonlyArray<string>): string => {
  // The first document holds pnpm itself.
  const start = lockfile.lastIndexOf("\n---\n") + 1;
  let lock = lockfile.slice(start);

  const cut = (pattern: string): string => {
    const [found = ""] = new RegExp(pattern, "mu").exec(lock) ?? [];

    lock = lock.replace(found, "");

    return found;
  };

  const isNeeded = (name: string, version: string): boolean =>
    new RegExp(
      `^ +${quoted(name)}:(?: |\\n +specifier: .*\\n +version: )${quoted(version)}$|: ${quoted(`${name}@${version}`)}$`,
      "mu",
    ).test(lock);

  const drop = (name: string, version: string): void => {
    if (isNeeded(name, version)) {
      return;
    }

    const snapshot = cut(`^  ${quoted(`${name}@${version}`)}:.*\\n(?: {4,}.*\\n)*\\n?`);
    const [plain = version] = version.split("(");

    // The same version can stay with other peers.
    if (!new RegExp(`^  '?${RegExp.escape(`${name}@${plain}`)}\\(.*:`, "mu").test(lock)) {
      cut(`^  ${quoted(`${name}@${plain}`)}:\\n(?: {4,}.*\\n)*\\n?`);
    }

    for (const [, child = "", target = ""] of snapshot.matchAll(
      /^ {6}'?([^':]+)'?: '?([^'\n]+)/gmu,
    )) {
      drop(child, target);
    }
  };

  for (const name of names) {
    cut(`^ {4}${quoted(name)}:\\n(?: {6}.*\\n)+`);

    const direct = cut(`^ {6}${quoted(name)}:\\n(?: {8}.*\\n)+`);
    const version = /version: '?([^'\n]+)/u.exec(direct)?.[1];

    if (version !== undefined) {
      drop(name, version);
    }
  }

  return lockfile.slice(0, start) + lock;
};
