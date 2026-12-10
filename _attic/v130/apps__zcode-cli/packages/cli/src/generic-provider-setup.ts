// Neutral "/login <provider>" and API-key setup (private copy, parent-approved 3:32 PM).
// Pure planning layer: turns "/login <provider> [--key-file PATH | --key-env NAME]" into a
// provider definition. Keys are NEVER taken from the command line or chat text: only from a
// private file or an environment variable name. Same path for every provider (parity).
import { readFileSync, statSync } from "node:fs";

export type GenericApiType = "anthropic-messages" | "openai-responses" | "openai-chat-completions";

export interface ProviderPreset {
  readonly id: string;
  readonly label: string;
  readonly apiType: GenericApiType;
  readonly baseUrl: string;
  readonly needsKey: boolean;
}

// Editable defaults. Base URLs must be re-verified against each vendor's docs before wiring.
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: "anthropic", label: "Anthropic", apiType: "anthropic-messages", baseUrl: "https://api.anthropic.com", needsKey: true },
  { id: "openai", label: "OpenAI", apiType: "openai-responses", baseUrl: "https://api.openai.com/v1", needsKey: true },
  { id: "kimi", label: "Kimi (Moonshot)", apiType: "openai-chat-completions", baseUrl: "https://api.moonshot.ai/v1", needsKey: true },
  { id: "ollama", label: "Ollama (local)", apiType: "openai-chat-completions", baseUrl: "http://localhost:11434/v1", needsKey: false },
];

export interface GenericLoginPlan {
  readonly providerId: string;
  readonly apiType: GenericApiType;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly modelId?: string;
  readonly reuseSavedKey?: boolean;
}

export class GenericLoginUsageError extends Error {}

const USAGE =
  "Usage: /login <provider> [--key-file PATH | --key-env NAME] [--base-url URL] [--api openai|anthropic|chat] [--model NAME]";

/** True for the two vendor ids that keep their own OAuth / coding-plan flow. */
export function isVendorLoginId(id: string): boolean {
  return id === "zai" || id === "bigmodel" || id === "zai-coding-plan-api-key" || id === "bigmodel-coding-plan-api-key";
}

export function planGenericLogin(
  args: readonly string[],
  env: Record<string, string | undefined> = process.env,
  readKey: (path: string) => string = defaultReadKeyFile,
  allowSavedKey = false,
): GenericLoginPlan {
  const [providerId, ...rest] = args;
  if (!providerId || providerId.startsWith("--")) throw new GenericLoginUsageError(USAGE);
  let keyFile: string | undefined;
  let keyEnv: string | undefined;
  let baseUrl: string | undefined;
  let api: string | undefined;
  let modelId: string | undefined;
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (value === undefined) throw new GenericLoginUsageError(USAGE);
    if (flag === "--key-file") keyFile = value;
    else if (flag === "--key-env") keyEnv = value;
    else if (flag === "--base-url") baseUrl = value;
    else if (flag === "--api") api = value;
    else if (flag === "--model") modelId = value.trim() || undefined;
    else throw new GenericLoginUsageError(`Unknown option ${flag}. ${USAGE}`);
  }
  if (keyFile && keyEnv) throw new GenericLoginUsageError("Use either --key-file or --key-env, not both.");
  const preset = PROVIDER_PRESETS.find((p) => p.id === providerId);
  const apiType = api ? apiTypeFromFlag(api) : preset?.apiType;
  const url = baseUrl ?? preset?.baseUrl;
  if (!apiType || !url) {
    throw new GenericLoginUsageError(`Unknown provider "${providerId}": pass --base-url and --api for a custom endpoint. ${USAGE}`);
  }
  if (!/^https?:\/\//u.test(url)) throw new GenericLoginUsageError("--base-url must start with http:// or https://");
  const needsKey = preset?.needsKey ?? true;
  let apiKey: string | undefined;
  if (keyFile) apiKey = readKey(keyFile).trim();
  else if (keyEnv) apiKey = env[keyEnv]?.trim();
  if (needsKey && !apiKey && !allowSavedKey) {
    throw new GenericLoginUsageError(
      `${providerId} needs an API key: pass --key-file PATH (private file) or --key-env NAME. Keys are never accepted on the command line or in chat.`,
    );
  }
  return { providerId, apiType, baseUrl: url, ...(apiKey ? { apiKey } : {}), ...(needsKey && !apiKey ? { reuseSavedKey: true } : {}), ...(modelId ? { modelId } : {}) };
}

function apiTypeFromFlag(flag: string): GenericApiType | undefined {
  if (flag === "anthropic") return "anthropic-messages";
  if (flag === "openai") return "openai-responses";
  if (flag === "chat") return "openai-chat-completions";
  return undefined;
}

function defaultReadKeyFile(path: string): string {
  const st = statSync(path);
  // Refuse group/world readable key files on POSIX.
  if (process.platform !== "win32" && (st.mode & 0o077) !== 0) {
    throw new GenericLoginUsageError(`Key file ${path} must not be readable by group or others (chmod 600).`);
  }
  return readFileSync(path, "utf8");
}

/**
 * What a bare "login" (no provider named) prints. It used to start the Z.ai browser sign-in without
 * asking, which put one vendor first (and, with the vendor address switch on, opened a Z.ai page).
 * Now it only lists the choices; nothing is contacted. Naming zai or bigmodel still runs that sign-in.
 */
export function bareLoginHelp(): string {
  const lines = [
    "Connect a model. Name the provider you want; no account on any vendor's site is needed:",
    "",
    ...PROVIDER_PRESETS.map(
      (p) => `  login ${p.id}   ${p.label}${p.needsKey ? " (key from a private file or env variable)" : " (no key)"}`,
    ),
    "  login <name> --base-url URL --api chat|openai|anthropic --key-file PATH --model NAME   any other server",
    "",
    "Keys are never typed here: use --key-file PATH or --key-env NAME.",
    "Z.ai and BigModel sign-in is still available by naming it: login zai or login bigmodel (their addresses are switched off in this copy unless SPARK_ALLOW_VENDOR_ENDPOINTS=1).",
  ];
  return lines.join("\n") + "\n";
}
