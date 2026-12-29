import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { APP_DIR, childEnv } from "./cf.ts";

// 2 is for a command that keeps stdout for its result.
export const isAnswering = (commit: string, output: "inherit" | 2, origin?: string): boolean => {
  const script = join(import.meta.dirname, "deploy-verify.ts");
  const flags = origin === undefined ? [] : ["--origin", origin];

  return (
    spawnSync(process.execPath, [script, commit, ...flags], {
      cwd: APP_DIR,
      env: childEnv({}),
      stdio: ["inherit", output, "inherit"],
    }).status === 0
  );
};
