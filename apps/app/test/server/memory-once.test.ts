import { Layer } from "effect";

import { onceActions } from "../contracts/once-actions.ts";
import { onceContract } from "../contracts/once.ts";
import { ordersContract } from "../contracts/orders.ts";
import { memoryOrderStore } from "../support/orders.ts";
import { memoryServices } from "../support/server.ts";

const live = memoryServices();

onceActions.forEach((action) => {
  onceContract(action, live, null);
});

const orders = memoryOrderStore();

ordersContract(() => Layer.merge(live(), orders), null);
