import type { ForkIdentityInput } from "./contract.js";
import { createForkIdentityMap } from "./index.js";

/** Allocates identities first, then builds messages, Goal and notice in the atomic commit, avoiding inconsistent references from separate generation.*/
export function prepareForkIdentityExample(input: ForkIdentityInput) {
  return createForkIdentityMap(input);
}
