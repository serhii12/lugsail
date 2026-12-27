import {
  memoryIdentityStore,
  memorySessionStore,
} from "../../src/server/business/auth/internal/stores/memory.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { idempotencyStoreContract } from "../contracts/idempotency-store.ts";
import { identityStoreContract } from "../contracts/identity-store.ts";
import { sessionStoreContract } from "../contracts/session-store.ts";

sessionStoreContract(memorySessionStore);

const identities = memoryIdentityStore();

identityStoreContract(() => identities);

idempotencyStoreContract(memoryIdempotencyStore);
