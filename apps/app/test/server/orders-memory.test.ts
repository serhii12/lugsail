import { memoryOrderStore } from "../../src/server/business/orders/internal/stores/memory.ts";
import { orderStoreContract } from "../contracts/order-store.ts";
import { paymentsContract } from "../contracts/payments.ts";

const store = memoryOrderStore();

orderStoreContract(() => store, null);

paymentsContract(() => store);
