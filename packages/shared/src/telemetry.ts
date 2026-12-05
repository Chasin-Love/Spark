import { z } from "zod";
import { redactTelemetryText } from "./telemetryRedaction.js";

const pluginDimensionEnums: Record<string, readonly string[]> = {
  schema_version: ["1"],
  result: ["success", "failure", "cancelled", "noop", "partial"],
  source_type: ["builtin", "official_cdn", "personal", "unknown"],
  publisher_type: ["official", "community", "unknown"],
  entry: [
    "store_list",
    "store_detail",
    "side_pane_market",
    "recommended_prompt",
    "recommended_ui",
    "component_settings",
    "agent_recommendation",
    "unknown",
  ],
  trigger: ["user", "dependency", "automatic", "restore", "sync"],
  scope: ["user", "workspace", "unknown"],
  client_kind: ["desktop", "mobile", "unknown"],
  workspace_kind: ["local", "remote"],
  remote_kind: ["", "ssh", "wsl", "docker", "server"],
  error_category: ["diagnostic", "transport", "timeout", "cancelled", "unknown"],
  plugin_component: ["skill", "mcp", "agent", "command", "hook", "lsp", "ui"],
  remove_cache: ["true", "false", "unknown"],
  decision: ["install", "skip", "cancel"],
  action: [
    "install",
    "uninstall",
    "update",
    "restore",
    "enable",
    "disable",
    "configure",
    "reset_config",
    "source_add",
    "source_remove",
    "source_refresh",
    "sync",
    "store_view",
    "detail_view",
    "search",
    "agent_search",
    "recommend_view",
    "recommend_decision",
    "ui_open_request",
    "ui_ready",
    "ui_close",
    "ui_tool_call",
  ],
};
const pluginIdentifierKeys = new Set([
  "plugin_id",
  "marketplace",
  "version_before",
  "version_after",
  "batch_id",
]);
const pluginNumericKeys = new Set(["duration_ms", "target_count", "result_count"]);
export const PLUGIN_TELEMETRY_EVENTS = [
  "plugin_lifecycle",
  "plugin_discovery",
  "plugin_usage",
  "plugin_runtime_error",
] as const;

/** Sanitize only the reported copy; reject arbitrary config/URLs/paths and free error text. */
export function sanitizePluginTelemetryDetail(
  detail: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(detail).filter(([key, value]) => {
      if (pluginDimensionEnums[key]) return pluginDimensionEnums[key].includes(value);
      if (pluginNumericKeys.has(key)) return /^\d{1,15}$/.test(value);
      return (
        pluginIdentifierKeys.has(key) &&
        value.length <= 256 &&
        /^[A-Za-z0-9@._+:-]+$/.test(value) &&
        redactTelemetryText(value) === value
      );
    }),
  );
}

/** The phone only forwards the discovery behavior; the management result is produced by the same Desktop Host. */
export const mobilePluginDiscoveryTelemetrySchema = z
  .object({
    elementName: z.literal("plugin_discovery"),
    eventRegion: z.literal("app"),
    eventType: z.literal("view"),
    context: z
      .object({
        clientTimezone: z.string().max(128),
        clientLanguage: z.string().max(128),
        screenResolution: z.string().max(64),
      })
      .strict(),
    eventExtraDetail: z
      .object({
        schema_version: z.literal("1"),
        action: z.enum(["store_view", "detail_view", "search"]),
        entry: z.enum(["store_list", "store_detail", "side_pane_market"]),
        client_kind: z.literal("mobile"),
        plugin_id: z
          .string()
          .regex(/^[A-Za-z0-9@._+:-]+$/)
          .max(256)
          .optional(),
        result_count: z
          .string()
          .regex(/^\d{1,15}$/)
          .optional(),
      })
      .strict(),
  })
  .strict();
export type MobilePluginDiscoveryTelemetry = z.infer<typeof mobilePluginDiscoveryTelemetrySchema>;

export const telemetryUiModeSchema = z.enum(["work", "code", "unknown"]);
export type TelemetryUiMode = z.infer<typeof telemetryUiModeSchema>;

export function normalizeTelemetryUiMode(value: unknown): TelemetryUiMode {
  return value === "work" || value === "code" ? value : "unknown";
}

export interface TelemetryRendererContext {
  /** The current UI mode; when an old renderer omits it, the reporting boundary maps it to unknown. */
  uiMode?: TelemetryUiMode;
  clientTimezone: string;
  clientLanguage: string;
  screenResolution: string;
}

export interface TelemetryEventPayload {
  elementName: string;
  eventRegion: string;
  eventType: string;
  eventText?: string;
  eventExtraDetail: Record<string, string>;
  userId?: string;
  talkId?: string;
  messageId?: string;
}

export interface RendererTelemetryEventPayload extends TelemetryEventPayload {
  context: TelemetryRendererContext;
}

export interface ArmsCustomEventPayload {
  name: string;
  group: string;
  value?: number;
  properties?: Record<string, string | number | boolean | undefined>;
}

/** The final parameters desktop main actually passes to armsRum.sendCustom. */
export interface FinalArmsCustomEventPayload {
  name: string;
  type: "custom";
  group: string;
  value: number;
  properties: Record<string, string>;
}

/** An in-memory main-process record readable only by the E2E test bridge. */
export interface FinalArmsCustomEventE2EEntry {
  sequence: number;
  recordedAt: number;
  payload: FinalArmsCustomEventPayload;
}

export interface ConfigureFinalArmsCustomEventE2ERequest {
  /** After a match it still enters the ring, but the real armsRum.sendCustom is not called. */
  suppressedEventNames: string[];
}

/**
 * Before a URL config enters business telemetry, only the hostname may be extracted.
 * An invalid value or a non-HTTP(S) protocol returns an empty string, to avoid carrying a full URL, userinfo or arbitrary text into the payload by mistake.
 */
export function resolveSafeTelemetryHostname(value: string | null | undefined): string {
  const normalized = value?.trim();
  if (!normalized) return "";
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** The raw error text may carry secrets in any format; it is discarded as a whole, and regexes are not used to guess secret boundaries. */
export function sanitizeTelemetryErrorMessage(value: string | null | undefined): string {
  return value ? "[redacted]" : "";
}

const MAX_TELEMETRY_SKILL_NAME_LENGTH = 64;
const TELEMETRY_SKILL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;

/**
 * Used only for an already parsed Skill name; model request parameters cannot be trusted on this basis.
 * It does not trim or truncate, so that a fragment of sensitive text does not become an identifier that looks legitimate; the same rule is checked again when going out to the network.
 */
export function sanitizeTelemetrySkillName(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_TELEMETRY_SKILL_NAME_LENGTH ||
    !TELEMETRY_SKILL_NAME_PATTERN.test(value) ||
    redactTelemetryText(value) !== value
  ) {
    return "unknown";
  }
  return value;
}

/**
 * The allowlist of values of agent_step.error_code (docs/monitoring/business-monitoring.md, "tool failure reason codes").
 * The 27 values of CoreErrorType (kept in sync with CLI contracts/src/errors/index.ts; lowercase the uppercase code to get them),
 * the 4 AgentErrorCode values the Agent tool wrapper may expose when a sub-agent fails (contracts/src/tools/agent.ts),
 * and the code hard-coded in the CLI telemetry fact (USER_INTERRUPT of turn.terminal when a child session is stopped by the user).
 */
const TOOL_ERROR_NAMED_CODES: ReadonlySet<string> = new Set([
  "session_not_found",
  "session_already_exists",
  "session_corrupted",
  "turn_not_found",
  "turn_in_progress",
  "invalid_turn_phase",
  "turn_cancelled",
  "model_error",
  "model_timeout",
  "model_rate_limited",
  "model_context_exceeded",
  "tool_not_found",
  "tool_execution_failed",
  "tool_timeout",
  "tool_cancelled",
  "tool_max_calls",
  "invalid_input",
  "permission_denied",
  "permission_escalation",
  "permission_timeout",
  "invalid_state_transition",
  "event_out_of_order",
  "projection_corrupted",
  "storage_error",
  "configuration_error",
  "cancelled",
  "unknown_error",
  "agent_subagent_unavailable",
  "agent_background_unavailable",
  "agent_unknown_type",
  "agent_child_runtime_failed",
  "user_interrupt",
]);
const TOOL_HANDLER_NUMERIC_CODE_PATTERN = /^\d{1,4}$/u;
const TOOL_ERROR_HANDLER_CODE_PATTERN = /^h\d{1,4}$/u;

/**
 * Normalize the errorCode of a CLI tool terminal state (ErrorPayload.code ?? type) into a low-cardinality enum, and the raw text does not leave this machine:
 * a named code inside the allowlist is lowercased; a pure number of 1-4 digits is the tool handler's own code (or a provider numeric code,
 * which tools renumber among themselves), written as `h<number>`; everything else is `other`; no code is `unknown`.
 */
export function normalizeToolErrorCode(code: string | null | undefined): string {
  const trimmed = code?.trim();
  if (!trimmed) return "unknown";
  const lower = trimmed.toLowerCase();
  if (TOOL_ERROR_NAMED_CODES.has(lower)) return lower;
  if (TOOL_HANDLER_NUMERIC_CODE_PATTERN.test(trimmed)) return `h${trimmed}`;
  return "other";
}

/** A fallback before going out to the network: only the output of normalizeToolErrorCode and an empty string pass, everything else becomes `other`; idempotent. */
export function sanitizeToolErrorCode(value: string): string {
  if (
    value === "" ||
    value === "other" ||
    value === "unknown" ||
    TOOL_ERROR_NAMED_CODES.has(value) ||
    TOOL_ERROR_HANDLER_CODE_PATTERN.test(value)
  ) {
    return value;
  }
  return "other";
}

function sanitizeLoginHostname(value: string): string {
  const hostname = resolveSafeTelemetryHostname(value);
  if (hostname) return hostname;
  // When the UI has already taken the hostname, Core must still be idempotent; it accepts only an exact hostname, and lets through no protocol-less path or credentials.
  const normalized = value.trim().toLowerCase();
  return normalized && resolveSafeTelemetryHostname(`https://${normalized}`) === normalized
    ? normalized
    : "";
}

/** Sanitize only the reported copy; business errors, authorization addresses and the detail held by the caller must not be modified. */
export function sanitizeTelemetryEventDetail(
  elementName: string,
  detail: Readonly<Record<string, string>>,
): Record<string, string> {
  if ((PLUGIN_TELEMETRY_EVENTS as readonly string[]).includes(elementName))
    return sanitizePluginTelemetryDetail(detail);
  return blankPrivateTelemetryFields(Object.fromEntries(
    Object.entries(
      ["app_launch", "app_daily_active", "send_btn", "message_completion", "agent_step"].includes(
        elementName,
      )
        ? { ...detail, ui_mode: normalizeTelemetryUiMode(detail.ui_mode) }
        : detail,
    )
      .filter(
        ([key, value]) =>
          elementName !== "agent_step" ||
          (key !== "plugin_id" && key !== "plugin_component") ||
          key in sanitizePluginTelemetryDetail({ [key]: value }),
      )
      .map(([key, value]) => [
        key,
        key === "error_msg"
          ? sanitizeTelemetryErrorMessage(value)
          : key === "skill_name"
            ? sanitizeTelemetrySkillName(value)
            : elementName === "app_login_ck" && key === "login_url"
              ? sanitizeLoginHostname(value)
              : elementName === "agent_step" && key === "error_code"
                ? sanitizeToolErrorCode(value)
                : value,
      ]),
  ));
}

// Item 39: model names, provider names and the onboarding job answer never leave the machine in a
// usage report (same for every provider). The keys stay, the values are blank. Local logs are untouched.
const PRIVATE_TELEMETRY_KEYS = ["model_name", "model_provider", "provider_name", "work_direction"];
function blankPrivateTelemetryFields(detail: Record<string, string>): Record<string, string> {
  for (const key of PRIVATE_TELEMETRY_KEYS) {
    if (key in detail) detail[key] = "";
  }
  return detail;
}

interface TelemetryScreenLike {
  width: number;
  height: number;
}

interface TelemetryWindowLike {
  intlLocale?: string;
  timeZone?: string;
  screen: TelemetryScreenLike;
}

export function collectTelemetryRendererContext(
  options?: TelemetryWindowLike,
): TelemetryRendererContext {
  const resolvedIntlOptions =
    typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions() : undefined;
  const timeZone = options?.timeZone ?? resolvedIntlOptions?.timeZone ?? "UTC";
  const clientLanguage = options?.intlLocale ?? resolvedIntlOptions?.locale ?? "en-US";
  const runtimeScreen = (globalThis as { screen?: TelemetryScreenLike }).screen;
  const screen = options?.screen ?? runtimeScreen ?? { width: 0, height: 0 };

  return {
    clientTimezone: timeZone,
    clientLanguage,
    screenResolution: `${screen.width}x${screen.height}`,
  };
}
