import { memorySessionStore } from "../../src/server/business/auth/internal/stores/memory.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { idempotencyStoreContract } from "../contracts/idempotency-store.ts";
import { sessionStoreContract } from "../contracts/session-store.ts";

sessionStoreContract(memorySessionStore);

idempotencyStoreContract(memoryIdempotencyStore);
