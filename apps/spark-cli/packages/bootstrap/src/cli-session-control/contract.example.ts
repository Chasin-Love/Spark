import type { CliSessionControlRuntimeOptions } from "./contract.js";
import { createCliSessionControlRuntime } from "./module.js";

/** Assembly takes control first, then creates and registers the current root; the host awaits close before closing shared resources. */
export function composeCliSessionControl(options: CliSessionControlRuntimeOptions) {
  return createCliSessionControlRuntime(options);
}
