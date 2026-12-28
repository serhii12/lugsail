import { once } from "node:events";
import { createInterface, type Interface } from "node:readline/promises";
import type { Writable } from "node:stream";

// Undefined when the input ends with no answer.
const answerOf = async (terminal: Interface, question: string): Promise<string | undefined> => {
  try {
    return await Promise.race([
      terminal.question(question).catch(() => undefined),
      // A last line with no line break, as in a pipe, comes only this way.
      once(terminal, "line").then(([line]) => String(line)),
      once(terminal, "close").then(() => undefined),
    ]);
  } finally {
    // Also gives a real terminal back to the shell as it was.
    terminal.close();
  }
};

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

  return answerOf(
    createInterface({ input: process.stdin, output, terminal: isTerminal }),
    question,
  );
};

// only: cloudflare

// The same, and nothing of what the person types shows. What comes next starts on a line of its own.
export const askSecret = async (
  question: string,
  output: Writable,
): Promise<string | undefined> => {
  if (process.stdin.readableEnded) {
    output.write(`${question}\n`);

    return undefined;
  }

  // As a terminal, readline takes each key itself, so the terminal does not repeat it. With no output,
  // readline does not either. This looks only at the input, because the output can go to a file.
  const terminal = createInterface({ input: process.stdin, terminal: process.stdin.isTTY });

  try {
    // Only now, because the terminal repeats what comes before.
    output.write(question);

    const answer = await answerOf(terminal, "");

    output.write("\n");

    return answer;
  } finally {
    // After an error too. If not, the shell would show nothing of what the person types next.
    terminal.close();
  }
};
// end
