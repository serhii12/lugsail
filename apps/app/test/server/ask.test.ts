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

// only: cloudflare

// Asks for a secret in the same way. `modes` says what readline told the terminal, and what stood there by
// then: a terminal that is not in raw mode repeats each key by itself.
const askSecretWith = (typed: string, isTerminal: boolean, isShownOnTerminal = isTerminal) =>
  JSON.parse(
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { Writable } from "node:stream";
         import { askSecret } from ${JSON.stringify(ASK)};
         let shown = "";
         const modes = [];
         const output = new Writable({
           write: (chunk, _encoding, next) => { shown += chunk; next(); },
         });
         output.isTTY = ${isShownOnTerminal};
         process.stdin.isTTY = ${isTerminal};
         process.stdin.setRawMode = (raw) => { modes.push([raw, shown]); };
         const answer = await askSecret("Password: ", output);
         console.log(JSON.stringify({ answer: answer ?? null, shown, modes }));`,
      ],
      { input: typed, encoding: "utf8" },
    ).stdout,
  );

it.each([
  ["", true],
  [", also when the output goes to a file", false],
])("shows nothing of a secret that a person types%s", (_name, isShownOnTerminal) => {
  expect(askSecretWith("pw 1\r", true, isShownOnTerminal)).toEqual({
    answer: "pw 1",
    shown: "Password: \n",
    modes: [
      [true, ""],
      [false, "Password: "],
    ],
  });
});

it.each([
  ["a line of a pipe", "pw 1\n", "pw 1"],
  ["nobody", "", null],
])("takes a secret from %s", (_name, typed, answer) => {
  expect(askSecretWith(typed, false)).toEqual({ answer, shown: "Password: \n", modes: [] });
});

it("takes Ctrl-C for no answer, shows nothing and gives the terminal back", () => {
  expect(askSecretWith("pw\u0003", true)).toEqual({
    answer: null,
    shown: "Password: \n",
    modes: [
      [true, ""],
      [false, "Password: "],
    ],
  });
});

// If not, the shell would show nothing of what the person types next. The input breaks in the next tick,
// which is before Node can see that it is at its end.
it.each([
  ["askSecret", "the output breaks", `output.write = () => { throw new Error("broken"); };`],
  [
    "askSecret",
    "the input breaks",
    `process.nextTick(() => process.stdin.destroy(new Error("broken")));`,
  ],
  [
    "askPerson",
    "the input breaks",
    `process.nextTick(() => process.stdin.destroy(new Error("broken")));`,
  ],
])("%s gives the terminal back when %s", (ask, _name, fault) => {
  const { stdout } = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import { Writable } from "node:stream";
       import { ${ask} } from ${JSON.stringify(ASK)};
       const modes = [];
       const output = new Writable({ write: (_chunk, _encoding, next) => { next(); } });
       output.isTTY = true;
       process.stdin.isTTY = true;
       process.stdin.setRawMode = (raw) => { modes.push(raw); };
       ${fault}
       const end = await ${ask}("Password: ", output).then(() => "answer", ({ message }) => message);
       console.log(JSON.stringify({ end, modes }));`,
    ],
    { encoding: "utf8" },
  );

  expect(JSON.parse(stdout)).toEqual({ end: "broken", modes: [true, false] });
});
// end
