import { SECRETS } from "#database/cloudflare/secrets";

import cloudflareConfig from "../../cloudflare.config.ts";
import { secretNames } from "./deploy-rules.ts";

// A rollback must start while a feature is broken, so nothing here loads the code of one.
export const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

export const appSecrets = secretNames(worker.env);

// No secret, but a log is no place for it.
export const fromShell = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  ...SECRETS.shell,
  ...appSecrets,
];

export const secrets = [...fromShell, ...SECRETS.typed];
