import cloudflareConfig from "../../cloudflare.config.ts";
import { missingValues, secretNames, secretValues } from "./deploy-rules.ts";

const { env } = cloudflareConfig({ mode: "production", isPreview: false }).worker;
const missing = missingValues(secretNames(env), process.env);

if (missing.length > 0) {
  throw new Error(missing.join("\n"));
}

// For `cf deploy --secrets-file`. The deploy job sends this to a private file, never to the log.
console.log(JSON.stringify(secretValues(env, process.env)));
