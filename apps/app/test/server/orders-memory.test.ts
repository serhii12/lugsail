import { memoryOrderStore } from "../../src/server/business/orders/internal/stores/memory.ts";
import { orderStoreContract } from "../contracts/order-store.ts";

const store = memoryOrderStore();

orderStoreContract(() => store, null);
