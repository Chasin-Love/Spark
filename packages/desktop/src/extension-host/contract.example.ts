import type {
  ExtensionHostSupervisor,
  ExtensionHostSupervisorDeps,
} from "#src/extension-host/contract.js";

// Main usage: create once; register after each Window Host spawn; dispose in parallel in the exit barrier.
export async function useSupervisor(
  create: (deps: ExtensionHostSupervisorDeps) => ExtensionHostSupervisor,
  windowHost: Parameters<ExtensionHostSupervisor["trackWindowHost"]>[0],
): Promise<void> {
  const supervisor = create({ logger: console });
  supervisor.trackWindowHost(windowHost);
  await supervisor.dispose();
}
