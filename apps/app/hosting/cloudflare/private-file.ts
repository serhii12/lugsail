import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

  // A signal, such as Ctrl-C or a run that is canceled, ends Node without the `finally` below.
  const removeAndEnd = (signal: NodeJS.Signals) => {
    remove();
    process.kill(process.pid, signal);
  };

  process.once("SIGINT", removeAndEnd);
  process.once("SIGTERM", removeAndEnd);

  try {
    const path = join(folder, name);

    writeFileSync(path, text, { mode: 0o600 });

    return await use(path);
  } finally {
    // First, because a signal in between must still find someone who removes it.
    remove();
    process.off("SIGINT", removeAndEnd);
    process.off("SIGTERM", removeAndEnd);
  }
};
