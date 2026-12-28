import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { APP_DIR, childEnv } from "./cf.ts";

// Waits until this commit answers visitors, and says so at the terminal. `output` is where its good news
// goes: 2 for a command that keeps stdout for its result.
export const isAnswering = (commit: string, output: "inherit" | 2): boolean =>
  spawnSync(process.execPath, [join(import.meta.dirname, "deploy-verify.ts"), commit], {
    cwd: APP_DIR,
    env: childEnv({}),
    stdio: ["inherit", output, "inherit"],
  }).status === 0;
