import { databaseFor } from "#database/cloudflare/binding";

import cloudflareConfig from "../../cloudflare.config.ts";
import { runDeployToken } from "./deploy-token-run.ts";
import { startAtTerminal } from "./person.ts";
import { rightsFor } from "./token-rights.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

await startAtTerminal((io) =>
  runDeployToken(io, {
    domains: worker.domains,
    rights: rightsFor(databaseFor("production").binding.type),
  }),
);
