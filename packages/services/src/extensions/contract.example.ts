import type { IExtensionsService } from "#src/extensions/contract.js";

// How the Renderer uses it: subscribe first, the first message is the current snapshot (or detached), and afterwards come deltas and later snapshots.
export function watchContributions(service: IExtensionsService): () => void {
  const subscription = service.onDynamicContributions(undefined)((message) => {
    void message.kind;
  });
  return () => subscription.dispose();
}

export async function reloadExtensions(service: IExtensionsService): Promise<void> {
  await service.reload();
}
