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
  readonly status: number | undefined;
  readonly errors: ReadonlyArray<{ readonly code?: number; readonly message?: string }>;
  // After any other failure, Cloudflare can have made something.
  readonly isRefusal: boolean;
}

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

// In one move, so that a run that is killed leaves the old file or the new one.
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
