import { Layer } from "effect";

import {
  type JobRows,
  memoryJobStore,
} from "../../src/server/business/jobs/internal/stores/memory.ts";
import {
  memoryOrderStore,
  type Rows,
} from "../../src/server/business/orders/internal/stores/memory.ts";

// Orders and jobs that share one memory, as two tables share one database.
export const memoryShop = (rows: Rows = new Map(), jobs: JobRows = new Map()) =>
  Layer.merge(memoryOrderStore(rows, jobs), memoryJobStore(jobs));
