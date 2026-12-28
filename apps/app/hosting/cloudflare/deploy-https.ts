import { Schema } from "effect";

import { askCloudflare, CloudflareFailure, PASS, tell, type Verdict } from "./deploy-api.ts";

const decodeDomains = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ result: Schema.Array(Schema.Struct({ zone_id: Schema.String })) }),
  ),
);

const decodeZones = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ result: Schema.Array(Schema.Struct({ id: Schema.String })) }),
  ),
);

const decodeSetting = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ result: Schema.Struct({ value: Schema.Literals(["on", "off"]) }) }),
  ),
);

// Every name that the zone can have: `app.harbor.example`, then `harbor.example`.
export const zoneNames = (hostname: string): ReadonlyArray<string> => {
  const labels = hostname.split(".");

  return labels.slice(0, -1).map((_label, index) => labels.slice(index).join("."));
};

const zoneOf = async (hostname: string, env: NodeJS.ProcessEnv): Promise<string> => {
  const account = env["CLOUDFLARE_ACCOUNT_ID"] ?? "";
  const query = new URLSearchParams({ hostname });

  const [domain] = decodeDomains(
    await askCloudflare(`/accounts/${account}/workers/domains?${query.toString()}`, env),
  ).result;

  if (domain !== undefined) {
    return domain.zone_id;
  }

  // Before the first deploy, only the list of zones knows it. That takes a right of its own.
  const answers = await Promise.all(
    zoneNames(hostname).map((name) =>
      askCloudflare(`/zones?${new URLSearchParams({ name }).toString()}`, env),
    ),
  );

  const zone = answers.flatMap((answer) => decodeZones(answer).result)[0];

  if (zone === undefined) {
    throw new Error("The token sees no zone for this hostname.");
  }

  return zone.id;
};

// The files of the build go out without the Worker, so only the zone can send plain http to https.
export const checkHttps = async (hostname: string, env: NodeJS.ProcessEnv): Promise<Verdict> => {
  try {
    const zone = await zoneOf(hostname, env);
    const answer = await askCloudflare(`/zones/${zone}/settings/always_use_https`, env);

    return decodeSetting(answer).result.value === "on"
      ? PASS
      : tell(
          `Warning: "Always Use HTTPS" is off in the zone of ${hostname}. If no redirect rule does the same, http:// shows the pages with no encryption. docs/launch.md says how to turn it on.`,
        );
  } catch (error) {
    const why =
      error instanceof CloudflareFailure && error.kind === "outage"
        ? error.message
        : "The API token cannot read the zone, which takes Zone Read before the first deploy.";

    return tell(
      `Not checked: whether http://${hostname} goes to https. ${why} A person must look at "Always Use HTTPS".`,
    );
  }
};
