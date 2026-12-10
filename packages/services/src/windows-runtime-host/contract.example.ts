/**
 * The standard calling example of windows-runtime-host: the agent writes code by imitation, and what is placed here is the one to imitate.
 */
import type { WindowsRuntimeHost } from "#src/windows-runtime-host/contract.js";

export async function exampleWindowsRuntimeHost(runtime: WindowsRuntimeHost): Promise<void> {
  runtime.onRootExit(() => {
    /* Root exit cannot release Job ownership. */
  });
  await runtime.start();
  await runtime.close(Date.now() + 3250);
}
