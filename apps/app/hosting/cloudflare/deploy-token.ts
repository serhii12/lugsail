import { databaseFor } from "#database/cloudflare/binding";

import cloudflareConfig from "../../cloudflare.config.ts";
import { askPerson } from "../ask.ts";
import { runDeployToken } from "./deploy-token-run.ts";
import { rightsFor } from "./token-rights.ts";

// `vp run deploy:token`: a person makes the token of the deploy job, and hands it to GitHub.
const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

const { exitCode, stdout } = await runDeployToken(
  {
    args: process.argv.slice(2),
    env: process.env,
    // To stderr, so that stdout holds only the result.
    ask: (question) => askPerson(question, process.stderr),
    tell: (line) => {
      process.stderr.write(`${line}\n`);
    },
  },
  { domains: worker.domains, rights: rightsFor(databaseFor("production").binding.type) },
);

process.stdout.write(stdout);

process.exitCode = exitCode;
