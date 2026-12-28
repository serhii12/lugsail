// The rights of the token that the deploy job uses, and no other place names them for the code. One more or
// one less is a decision, so a test holds the whole list. docs/deploy.md has it for a person.

const ACCOUNT = "com.cloudflare.api.account";

const ZONE = "com.cloudflare.api.account.zone";

export interface Right {
  // As https://developers.cloudflare.com/fundamentals/api/reference/permissions/ names it for the API. The
  // dashboard writes Edit in place of Write.
  readonly name: string;
  // What the right is for: the whole account, or the one zone of the app.
  readonly scope: typeof ACCOUNT | typeof ZONE;
}

const EVERY_PROJECT: ReadonlyArray<Right> = [
  // Uploads the Worker and its files, sets the cron, and reads which version is live.
  { name: "Workers Scripts Write", scope: ACCOUNT },
  // Attaches the domain.
  { name: "Workers Routes Write", scope: ZONE },
];

// By the type of the database binding.
const OF_DATABASE: ReadonlyArray<{ readonly binding: string; readonly right: Right }> = [
  // only: d1
  // Read is not enough, because the deploy applies the migrations.
  { binding: "d1", right: { name: "D1 Write", scope: ACCOUNT } },
  // end
  // only: postgres
  // The check before a deploy reads the address, the role and the caching.
  { binding: "hyperdrive", right: { name: "Hyperdrive Read", scope: ACCOUNT } },
  // end
];

// Undefined for a database that nobody wrote the right down for.
export const rightsFor = (binding: string): ReadonlyArray<Right> | undefined => {
  const found = OF_DATABASE.find((each) => each.binding === binding);

  return found === undefined ? undefined : [...EVERY_PROJECT, found.right];
};

// A right, with the ID that Cloudflare has for it today.
export interface Grant extends Right {
  readonly id: string;
}

export interface Place {
  readonly account: string;
  readonly zone: string;
}

// One policy for the account and one for the zone.
export const policiesFor = (grants: ReadonlyArray<Grant>, { account, zone }: Place) =>
  [[ACCOUNT, account] as const, [ZONE, zone] as const].map(([scope, id]) => ({
    effect: "allow",
    resources: { [`${scope}.${id}`]: "*" },
    permission_groups: grants.flatMap((grant) => (grant.scope === scope ? [{ id: grant.id }] : [])),
  }));

export const isForZone = ({ scope }: Right): boolean => scope === ZONE;
