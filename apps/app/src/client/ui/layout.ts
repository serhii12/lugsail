import * as stylex from "@stylexjs/stylex";

import { color, space } from "../styles/tokens.stylex.ts";

// Not in primitives.tsx, because Fast Refresh needs a file that exports only components.
export const layout = stylex.create({
  row: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: space.s3 },
  between: { justifyContent: "space-between" },
  stack: { display: "grid", gap: space.s3 },
  link: {
    color: color.accent,
    fontWeight: 600,
    outlineColor: color.accent,
    outlineOffset: "2px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
});
