// Ports and passwords must match compose.yaml and local-roles.sql. They are public.
const SERVER = "127.0.0.1:15432";
const POOLER = "127.0.0.1:16432";

export const ownerUrl = (database: string): string =>
  `postgres://lugsail_owner:dev-only-owner@${SERVER}/${database}`;

// Through the pooler, because production goes through Hyperdrive.
export const appUrl = (database: string): string =>
  `postgres://lugsail_app:dev-only-app@${POOLER}/${database}`;

export const superuserUrl = (database: string): string =>
  `postgres://postgres:dev-only-superuser@${SERVER}/${database}`;
