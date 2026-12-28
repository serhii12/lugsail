import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Ctrl-C, a run that is canceled, and a terminal window that is closed.
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

// Gives a secret to a program in a file, because others can read its arguments and its environment. Nobody
// else can open the folder, and it is gone afterwards.
export const inPrivateFile = async <Answer>(
  name: string,
  text: string,
  use: (path: string) => Promise<Answer>,
): Promise<Answer> => {
  const folder = mkdtempSync(join(tmpdir(), "release-"));

  const remove = () => {
    rmSync(folder, { recursive: true, force: true });
  };

  // A signal ends Node without the `finally` below.
  const removeAndEnd = (signal: NodeJS.Signals) => {
    remove();
    process.kill(process.pid, signal);
  };

  for (const signal of SIGNALS) {
    process.once(signal, removeAndEnd);
  }

  try {
    const path = join(folder, name);

    writeFileSync(path, text, { mode: 0o600 });

    return await use(path);
  } finally {
    // First, because a signal in between must still find someone who removes it.
    remove();

    for (const signal of SIGNALS) {
      process.off(signal, removeAndEnd);
    }
  }
};
