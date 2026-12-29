import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { APP_DIR, childEnv } from "./cf.ts";

// 2 is for a command that keeps stdout for its result.
export const isAnswering = (commit: string, output: "inherit" | 2): boolean =>
  spawnSync(process.execPath, [join(import.meta.dirname, "deploy-verify.ts"), commit], {
    cwd: APP_DIR,
    env: childEnv({}),
    stdio: ["inherit", output, "inherit"],
  }).status === 0;
