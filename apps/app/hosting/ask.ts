import { once } from "node:events";
import { createInterface } from "node:readline/promises";
import type { Writable } from "node:stream";

// One line from the person at the terminal. Undefined when nobody is there: the input then ends with no
// answer, as in a script.
export const askPerson = async (
  question: string,
  output: Writable,
): Promise<string | undefined> => {
  const terminal = createInterface({ input: process.stdin, output });

  const answer = await Promise.race([
    terminal.question(question).catch(() => undefined),
    once(terminal, "close").then(() => undefined),
  ]);

  terminal.close();

  return answer;
};
