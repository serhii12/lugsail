import { once } from "node:events";
import { createInterface } from "node:readline/promises";
import type { Writable } from "node:stream";

// One line from the person at the terminal. Undefined when nobody is there: the input then ends with no
// answer, as in a script.
export const askPerson = async (
  question: string,
  output: Writable,
): Promise<string | undefined> => {
  // After an earlier question, the input can be at its end already, and then nothing says so again.
  if (process.stdin.readableEnded) {
    output.write(question);

    return undefined;
  }

  // By itself, readline looks only at the output, and then repeats what comes from a file. A job ID must
  // not show there. On a real terminal, the person sees what they type.
  const isTerminal = process.stdin.isTTY && "isTTY" in output && output.isTTY === true;
  const terminal = createInterface({ input: process.stdin, output, terminal: isTerminal });

  const answer = await Promise.race([
    terminal.question(question).catch(() => undefined),
    // A last line with no line break, as in a pipe, comes only this way.
    once(terminal, "line").then(([line]) => String(line)),
    once(terminal, "close").then(() => undefined),
  ]);

  terminal.close();

  return answer;
};
