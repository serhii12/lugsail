const ACCOUNT = "com.cloudflare.api.account";

const ZONE = "com.cloudflare.api.account.zone";

export interface Right {
  // The name in the API. The dashboard writes Edit in place of Write.
  readonly name: string;
  readonly scope: typeof ACCOUNT | typeof ZONE;
}

const EVERY_PROJECT: ReadonlyArray<Right> = [
  // Also sets the cron, and reads which version is live.
  { name: "Workers Scripts Write", scope: ACCOUNT },
  // Attaches the domain.
  { name: "Workers Routes Write", scope: ZONE },
];

const OF_DATABASE: ReadonlyArray<{ readonly binding: string; readonly right: Right }> = [
  // only: d1
  // Read is not enough, because the deploy applies the migrations.
  { binding: "d1", right: { name: "D1 Write", scope: ACCOUNT } },
  // end
  // only: postgres
  { binding: "hyperdrive", right: { name: "Hyperdrive Read", scope: ACCOUNT } },
  // end
];

// Undefined for a database that nobody wrote the right down for.
export const rightsFor = (binding: string): ReadonlyArray<Right> | undefined => {
  const found = OF_DATABASE.find((each) => each.binding === binding);

  return found === undefined ? undefined : [...EVERY_PROJECT, found.right];
};

export interface Grant extends Right {
  readonly id: string;
}

export interface Place {
  readonly account: string;
  readonly zone: string;
}

export const policiesFor = (grants: ReadonlyArray<Grant>, { account, zone }: Place) =>
  [[ACCOUNT, account] as const, [ZONE, zone] as const].map(([scope, id]) => ({
    effect: "allow",
    resources: { [`${scope}.${id}`]: "*" },
    permission_groups: grants.flatMap((grant) => (grant.scope === scope ? [{ id: grant.id }] : [])),
  }));

export const isForZone = ({ scope }: Right): boolean => scope === ZONE;
