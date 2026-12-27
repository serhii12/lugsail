import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

const ASK = join(import.meta.dirname, "../../hosting/ask.ts");

// Asks in a program of its own, with a piped input. Each end can say that it is a terminal.
const askWith = (typed: string, { input, output }: Readonly<Record<"input" | "output", boolean>>) =>
  JSON.parse(
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { Writable } from "node:stream";
         import { askPerson } from ${JSON.stringify(ASK)};
         let shown = "";
         const output = new Writable({
           write: (chunk, _encoding, next) => { shown += chunk; next(); },
         });
         output.isTTY = ${output};
         process.stdin.isTTY = ${input};
         const answer = await askPerson("ID: ", output);
         console.log(JSON.stringify({ answer, shown }));`,
      ],
      { input: typed, encoding: "utf8" },
    ).stdout,
  );

it.each([
  ["a file on a terminal", { input: false, output: true }],
  ["a person whose terminal goes to a file", { input: true, output: false }],
])("does not repeat the answer of %s", (_name, ends) => {
  expect(askWith("whole-id\n", ends)).toEqual({ answer: "whole-id", shown: "ID: " });
});
