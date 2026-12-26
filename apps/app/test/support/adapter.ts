import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Schema } from "effect";

const Manifest = Schema.fromJsonString(
  Schema.Struct({ imports: Schema.Struct({ "#database/*": Schema.String }) }),
);

const { imports } = Schema.decodeUnknownSync(Manifest)(
  readFileSync(join(import.meta.dirname, "../../package.json"), "utf8"),
);

// The folder of the database that this app runs on, from the line of package.json that picks it.
export const activeDatabase = imports["#database/*"].split("/")[2] ?? "";
