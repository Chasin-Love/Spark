// Runs "login <provider> [--key-file|--key-env ...]" for ANY provider (private copy).
// Pure: persistence goes through an injected writer, output through injected functions.
// The key is never printed and never echoed in an error.
import { GenericLoginUsageError, planGenericLogin, type GenericLoginPlan } from "./generic-provider-setup.js";

export interface GenericProviderWriter {
  hasSavedKey?(providerId: string): Promise<boolean>;
  saveProvider(plan: GenericLoginPlan): Promise<{ configPath: string; credentialsPath: string }>;
}

export interface GenericLoginDeps {
  readonly env: Record<string, string | undefined>;
  readonly readKey: (path: string) => string;
  readonly writer: GenericProviderWriter;
  readonly write: (text: string) => void;
  readonly writeError?: (text: string) => void;
}

export async function runGenericLogin(args: readonly string[], deps: GenericLoginDeps): Promise<number> {
  try {
    const saved = args[0] && deps.writer.hasSavedKey ? await deps.writer.hasSavedKey(args[0]) : false;
    const plan = planGenericLogin(args, deps.env, deps.readKey, saved);
    const result = await deps.writer.saveProvider(plan);
    deps.write(
      [
        `Provider ready: ${plan.providerId} (${plan.baseUrl})`,
        `Model: ${plan.modelId ?? "none given (add --model NAME and run login again to pick one)"}`,
        `Key: ${plan.apiKey ? "saved to the private credential store" : plan.reuseSavedKey ? "kept the key already saved (not changed)" : "none needed"}`,
        `Credentials: ${result.credentialsPath}`,
        `Provider config: ${result.configPath}`,
      ].join("\n") + "\n",
    );
    return 0;
  } catch (error) {
    const message = error instanceof GenericLoginUsageError || error instanceof Error ? error.message : String(error);
    (deps.writeError ?? deps.write)(`Error: ${message}\n`);
    return 1;
  }
}
