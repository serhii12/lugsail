// client: layout styles shared by screens. Kept out of primitives.tsx, so that file exports
// components only and Fast Refresh keeps working.
import * as stylex from "@stylexjs/stylex";

import { color, space } from "../styles/tokens.stylex.ts";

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
