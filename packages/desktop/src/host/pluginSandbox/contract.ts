import type { PluginSandboxHandle, PluginSandboxRegisterInput } from "@spark/shared/mcp-apps";

/** Host-to-Main registration request correlation; owns only the pending transfer, no sandbox or session facts. */
export interface PluginSandboxRegistrationBridge {
  register(input: PluginSandboxRegisterInput): Promise<PluginSandboxHandle>;
  accept(
    result: Partial<PluginSandboxHandle> & { requestId: string; ok: boolean; error?: string },
  ): void;
  dispose(): void;
}
