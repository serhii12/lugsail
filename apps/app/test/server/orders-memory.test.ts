import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import type { Rows } from "../../src/server/business/orders/internal/stores/memory.ts";
import { type OrderRows, orderStoreContract } from "../contracts/order-store.ts";
import { paymentsContract } from "../contracts/payments.ts";
import { memoryShop } from "../support/memory-shop.ts";

const rows: Rows = new Map();
const store = memoryShop(rows);

const events: OrderRows["events"] = async (id) => rows.get(id)?.events ?? [];

orderStoreContract(
  () => store,
  {
    events,
    paymentId: async (id) => rows.get(id)?.paymentId ?? null,
  },
  null,
);

paymentsContract(() => store, memoryIdempotencyStore, events);
