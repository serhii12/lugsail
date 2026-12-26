import { lookup } from "node:dns/promises";

import { Schema } from "effect";

const decodeDomains = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ result: Schema.Array(Schema.Struct({ service: Schema.String })) }),
  ),
);

interface Verdict {
  readonly problems: ReadonlyArray<string>;
  readonly notes: ReadonlyArray<string>;
}

const PASS: Verdict = { problems: [], notes: [] };

const refuse = (problem: string): Verdict => ({ problems: [problem], notes: [] });

const leaveToPerson = (hostname: string, why: string): Verdict => ({
  problems: [],
  notes: [
    `Not checked: whether ${hostname} is in use. ${why} A person must look at its DNS records before a first deploy.`,
  ],
});

// Over HTTP, because `cf` has no command that lists the domains of Workers.
const readOwner = async (hostname: string, env: NodeJS.ProcessEnv): Promise<string | undefined> => {
  const base = env["CLOUDFLARE_API_BASE_URL"] ?? "https://api.cloudflare.com/client/v4";
  const query = new URLSearchParams({ hostname });

  const response = await fetch(
    `${base}/accounts/${env["CLOUDFLARE_ACCOUNT_ID"] ?? ""}/workers/domains?${query.toString()}`,
    {
      headers: { authorization: `Bearer ${env["CLOUDFLARE_API_TOKEN"] ?? ""}` },
      signal: AbortSignal.timeout(10_000),
    },
  );

  if (!response.ok) {
    throw new Error(`Cloudflare answered HTTP ${response.status}.`);
  }

  return decodeDomains(await response.text()).result[0]?.service;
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
  } catch {
    return leaveToPerson(hostname, "The API token cannot list the domains of Workers.");
  }
};
