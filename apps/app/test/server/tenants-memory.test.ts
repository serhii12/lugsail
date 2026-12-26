import type { Rows } from "../../src/server/business/tenants/internal/stores/memory.ts";
import { tenantsApiContract } from "../contracts/tenants-api.ts";
import { memoryServices } from "../support/server.ts";

const rows: Rows = { tenants: new Map(), members: new Map(), events: [] };

const services = memoryServices(undefined, undefined, rows);

tenantsApiContract(() => ({
  services,
  events: (tenantId) =>
    Promise.resolve(
      rows.events.filter((event) => event.tenantId === tenantId).map(({ name }) => name),
    ),
}));
