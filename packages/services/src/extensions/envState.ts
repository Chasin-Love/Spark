import { Emitter, type Event } from "@spark/rpc";
import type { ExtensionEnv } from "@spark/shared/extension-host";

// App environment (docs/plugins/extension-host.md section 16.11): the only owner is the Renderer (the UI language exists only in the Renderer).
// The same path as the workbench report: the Renderer reports, the Window Host keeps only the latest one, and nothing triggers if the content is unchanged.

export interface EnvState {
  report(next: ExtensionEnv): void;
  /** null when the Renderer has not reported yet. */
  current(): ExtensionEnv | null;
  readonly onDidChange: Event<ExtensionEnv>;
  dispose(): void;
}

export function createEnvState(): EnvState {
  let current: ExtensionEnv | null = null;
  const changed = new Emitter<ExtensionEnv>();
  return {
    report(next) {
      if (current && current.locale === next.locale) return;
      current = next;
      changed.fire(next);
    },
    current: () => current,
    onDidChange: changed.event,
    dispose() {
      changed.dispose();
    },
  };
}
