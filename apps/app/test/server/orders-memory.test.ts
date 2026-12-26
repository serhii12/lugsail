import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import {
  memoryOrderStore,
  type Rows,
} from "../../src/server/business/orders/internal/stores/memory.ts";
import { orderStoreContract } from "../contracts/order-store.ts";
import { paymentsContract } from "../contracts/payments.ts";

const rows: Rows = new Map();
const store = memoryOrderStore(rows);

orderStoreContract(
  () => store,
  {
    events: async (id) => rows.get(id)?.events ?? [],
    paymentId: async (id) => rows.get(id)?.paymentId ?? null,
  },
  null,
);

paymentsContract(() => store, memoryIdempotencyStore);
