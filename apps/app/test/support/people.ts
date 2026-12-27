import { createHash } from "node:crypto";

import { UserId } from "../../src/server/foundation/ids.ts";

// The same user for the same name, for a test where nobody signs in. After a sign-in, only the app
// knows the ID: ask `idOf` of requests.ts.
export const userNamed = (name: string): UserId => {
  const hex = createHash("sha256").update(name).digest("hex");

  return UserId.make(
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`,
  );
};
