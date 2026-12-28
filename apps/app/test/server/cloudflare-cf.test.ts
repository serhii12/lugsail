import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { expect, it } from "vite-plus/test";

import { askFastCf } from "../support/cloudflare-cf.ts";

const PROGRAM = join(import.meta.dirname, "../support/cloudflare-cf.ts");

const CALLS: Array<readonly [name: string, args: ReadonlyArray<string>]> = [];

// only: postgres
CALLS.push(["hyperdrive", ["hyperdrive", "list", "--page", "1", "--pages", "9"]]);
// end

// only: d1
CALLS.push(["d1", ["d1", "list", "--name", "harbor", "--pages", "9"]]);
// end

// A wrong flag in a deploy command must not pass only because the stand-in is not the real `cf`.
it.each(CALLS)(
  "the stand-in for cf refuses a flag of %s that it does not know",
  async (_, args) => {
    const asProgram = promisify(execFile)(process.execPath, [PROGRAM, ...args], { env: {} });

    await expect(askFastCf({}, args)).rejects.toThrow("Unsupported cf flag: --pages");
    await expect(asProgram).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("Unsupported cf flag: --pages"),
    });
  },
);
