import { lookup } from "node:dns/promises";

import { Schema } from "effect";

import {
  askCloudflare,
  CloudflareFailure,
  PASS,
  refuse,
  tell,
  type Verdict,
} from "./deploy-api.ts";

const decodeDomains = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ result: Schema.Array(Schema.Struct({ service: Schema.String })) }),
  ),
);

// The start of the note. The question to a person looks for it.
export const hostnameNotChecked = (hostname: string): string =>
  `Not checked: whether ${hostname} is in use.`;

const leaveToPerson = (hostname: string, why: string): Verdict =>
  tell(
    `${hostnameNotChecked(hostname)} ${why} A person must look at its DNS records before a first deploy.`,
  );

const readOwner = async (hostname: string, env: NodeJS.ProcessEnv): Promise<string | undefined> => {
  const query = new URLSearchParams({ hostname });
  const account = env["CLOUDFLARE_ACCOUNT_ID"] ?? "";

  const answer = await askCloudflare(
    `/accounts/${account}/workers/domains?${query.toString()}`,
    env,
  );

  return decodeDomains(answer).result[0]?.service;
};

const checkDns = async (hostname: string): Promise<Verdict> => {
  try {
    await lookup(hostname);

    return refuse(
      `${hostname} has a DNS record already, and no Worker owns it. A deploy would replace what is there. Choose a free hostname.`,
    );
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOTFOUND"
      ? PASS
      : leaveToPerson(hostname, "DNS did not answer.");
  }
};

// `cf deploy` takes a hostname over without asking, so this looks first.
export const checkHostname = async (
  hostname: string,
  worker: string,
  env: NodeJS.ProcessEnv,
): Promise<Verdict> => {
  try {
    const owner = await readOwner(hostname, env);

    if (owner === undefined) {
      return checkDns(hostname);
    }

    return owner === worker
      ? PASS
      : refuse(
          `${hostname} belongs to the Worker ${owner}. A deploy would take it over. Choose a free hostname.`,
        );
  } catch (error) {
    // An outage can be over in a minute, and a deploy that goes on could take the hostname over.
    if (error instanceof CloudflareFailure && error.kind === "outage") {
      return refuse(
        `Nobody could check whether ${hostname} is in use. ${error.message} Try again in a few minutes.`,
      );
    }

    return leaveToPerson(hostname, "The API token cannot list the domains of Workers.");
  }
};
