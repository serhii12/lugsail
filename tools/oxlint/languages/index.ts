import { eslintCompatPlugin } from "vite-plus/lint/plugins";

import { noLiteralTextRule } from "./rules/no-literal-text.ts";
import { noPhysicalDirectionRule } from "./rules/no-physical-direction.ts";

export default eslintCompatPlugin({
  meta: { name: "languages" },
  rules: {
    "no-literal-text": noLiteralTextRule,
    "no-physical-direction": noPhysicalDirectionRule,
  },
});
