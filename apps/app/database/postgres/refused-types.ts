import type { RefusedTypes } from "../../scripts/migration-rules.ts";

// Reads lower case with single spaces, from the first letter of the type.
const type = (pattern: string): RegExp =>
  new RegExp(String.raw`^(?:pg_catalog ?\. ?)?(?:${pattern})(?![a-z0-9_$])`, "u");

const DIGITS = String.raw`(?: ?\( ?\d+ ?\))?`;

export const REFUSED_TYPES: RefusedTypes = [
  [
    type(String.raw`timestamp${DIGITS}(?! ?\(| with time zone)`),
    "Use timestamptz. A timestamp without time zone does not say which moment it means.",
  ],
  [
    type(`timetz|time${DIGITS} with time zone`),
    "Use timestamptz. A time of day with an offset but no date does not know about summer time.",
  ],
  [
    type("(?:national )?char(?:acter)?(?: varying)?|n?varchar|nchar|bpchar"),
    "Use text, with CHECK (char_length(...) <= n) for a limit. A char pads with spaces, and a new limit on a varchar changes the type.",
  ],
  [
    type("(?:small|big)?serial|serial[248]"),
    "Use bigint GENERATED ALWAYS AS IDENTITY. The sequence of a serial needs a grant of its own, and an insert can skip it.",
  ],
  [
    type("money"),
    "Use an integer or a bigint in the smallest unit of the currency, such as cents. The currency of a money value is a setting of the server.",
  ],
];
