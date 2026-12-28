// What the make step of each database does in the same way.
import { rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Option, Schema } from "effect";

import type { Print } from "../hosting/cloudflare/cf.ts";

const decodeStderr = Schema.decodeUnknownOption(Schema.Struct({ stderr: Schema.String }));

const decodeError = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({
        status: Schema.Number,
        errors: Schema.optionalKey(
          Schema.Array(
            // `cf` can leave out either one.
            Schema.Struct({
              code: Schema.optionalKey(Schema.Number),
              message: Schema.optionalKey(Schema.String),
            }),
          ),
        ),
      }),
    }),
  ),
);

export interface CfFailure {
  readonly ok: false;
  // What Cloudflare answered. Undefined when no answer came.
  readonly status: number | undefined;
  readonly errors: ReadonlyArray<{ readonly code?: number; readonly message?: string }>;
  // Cloudflare said no, so it made nothing. After any other failure it can have made something.
  readonly isRefusal: boolean;
}

// The answer of a `cf` command that makes something. When it fails, what `cf` says goes to `print`.
export const tryCf = async (
  running: Promise<string>,
  print: Print,
): Promise<{ readonly ok: true; readonly answer: string } | CfFailure> => {
  try {
    return { ok: true, answer: await running };
  } catch (error) {
    const said = Option.match(decodeStderr(error), {
      onNone: () => "",
      onSome: ({ stderr }) => stderr,
    });

    const lines = said.split("\n").filter((line) => line.trim() !== "");

    for (const line of lines) {
      print(line);
    }

    const answer = lines.flatMap((line) => Option.toArray(decodeError(line)))[0]?.error;
    const status = answer?.status;

    return {
      ok: false,
      status,
      errors: answer?.errors ?? [],
      isRefusal: status !== undefined && status >= 400 && status < 500 && status !== 408,
    };
  }
};

// Writes the ID to made.json in this folder. In one move, so that a run that is killed leaves the old file
// or the new one.
export const saveMade = async (folder: string, id: string): Promise<void> => {
  const path = join(folder, "made.json");
  const next = `${path}.new`;

  try {
    await writeFile(next, `${JSON.stringify({ id }, null, 2)}\n`);
    await rename(next, path);
  } finally {
    await rm(next, { force: true });
  }
};
