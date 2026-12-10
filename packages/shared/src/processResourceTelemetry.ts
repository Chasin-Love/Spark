/**
 * The shared contract of whole-process CPU / memory monitoring instrumentation.
 *
 * Only constants and pure validation that 'main and the unit tests both need the same copy of' live here: the process role enum, the three event names,
 * the property key allowlist of each event, and the property count and privacy validation. The real sampling and aggregation are on the desktop main side.
 */

/** The 10 process roles of the first phase. */
export const PROCESS_RESOURCE_ROLES = [
  "main",
  "renderer_main",
  "renderer_guest",
  "gpu",
  "chromium_other",
  "host",
  "scheduler",
  "cli_chat",
  "cli_aux",
  "mcp",
] as const;

export type ProcessResourceRole = (typeof PROCESS_RESOURCE_ROLES)[number];

/**
 * The self-sampling period of zcode-cli, which is the beat contract between the CLI and the app:
 * on the CLI side it is the timer period, and on the main side it is both 'how long counts as one CLI sample' and the base of the expiry criterion (2 periods).
 * The two sides must share one source, otherwise changing the CLI beat would make main's `sample_count` silently deviate from the agreed value.
 */
export const SPARK_CLI_RESOURCE_SAMPLE_INTERVAL_MS = 60_000;

/**
 * The process lane of zcode-cli.
 *
 * lane is not a CLI protocol field -- the CLI process does not know which process manager started it, and the app-side services layer
 * tags it by the owning process manager when parsing a sample (`chat` is the workspace-level Agent, and the other two are control plane lanes).
 */
export const PROCESS_RESOURCE_CLI_LANES = ["chat", "plugin", "mcp-status"] as const;

export type ProcessResourceCliLane = (typeof PROCESS_RESOURCE_CLI_LANES)[number];

/**
 * lane -> role: `chat` maps to `cli_chat` (one process per workspace), and the other two lanes merge into `cli_aux`.
 *
 * The default (no lane) maps to `cli_chat`: the only possible source is a remote server with an older version that does not yet tag samples with a lane,
 * and what lives long and uses resources on a remote workspace is the chat lane; mapping to cli_chat is closer to the facts than dropping the whole sample.
 */
export function resolveCliProcessResourceRole(
  lane: ProcessResourceCliLane | undefined,
): Extract<ProcessResourceRole, "cli_chat" | "cli_aux"> {
  return lane === undefined || lane === "chat" ? "cli_chat" : "cli_aux";
}

/** Where the process actually runs; samples of a remote CLI / MCP carry remote themselves. */
export type ProcessResourceRuntimeSurface = "local" | "remote";

export const PROCESS_RESOURCE_EVENT_NAMES = {
  processWindow: "perf_process_window",
  systemWindow: "perf_system_window",
  toolExecResource: "perf_tool_exec_resource",
} as const;

export type ProcessResourceEventName =
  (typeof PROCESS_RESOURCE_EVENT_NAMES)[keyof typeof PROCESS_RESOURCE_EVENT_NAMES];

/** The upper limit of the property count of a single ARMS custom event (computed after merging global properties and event properties). */
export const ARMS_CUSTOM_EVENT_PROPERTY_LIMIT = 20;

/** The global properties common to all resource events. */
const PROCESS_RESOURCE_GLOBAL_PROPERTY_KEYS = [
  "platform",
  "app_version",
  "arms_env",
  "device_mid",
] as const;

/**
 * All possible properties of `perf_process_window` (21).
 * At most 20 in a single event: Node roles and renderer_main 20 (including the two heap items, no mcp_id),
 * mcp 19 (including mcp_id, no heap), gpu / renderer_guest / chromium_other 18.
 */
export const PERF_PROCESS_WINDOW_PROPERTY_KEYS = [
  ...PROCESS_RESOURCE_GLOBAL_PROPERTY_KEYS,
  "process_role",
  "runtime_surface",
  "arch",
  "logical_cpu_count",
  "total_memory_gb",
  "mcp_id",
  "background_ratio",
  "uptime_minutes",
  "cpu_percent_p95",
  "cpu_percent_peak",
  "rss_kb_total_mean",
  "rss_kb_total_peak",
  "rss_kb_max_process_peak",
  "heap_used_kb_mean",
  "heap_used_kb_peak",
  "process_count_peak",
  "sample_count",
] as const;

/** All properties of `perf_system_window` (17). */
export const PERF_SYSTEM_WINDOW_PROPERTY_KEYS = [
  ...PROCESS_RESOURCE_GLOBAL_PROPERTY_KEYS,
  "arch",
  "logical_cpu_count",
  "total_memory_gb",
  "background_ratio",
  "app_uptime_minutes",
  "system_cpu_percent_p95",
  "system_free_memory_kb_min",
  "app_cpu_percent_p95",
  "app_rss_kb_total_mean",
  "app_rss_kb_total_peak",
  "process_count_total_peak",
  "sample_count",
  "telemetry_self_ms",
] as const;

/** All properties of `perf_tool_exec_resource` (12; on Windows without the two tree_* items, 10 in total). */
export const PERF_TOOL_EXEC_RESOURCE_PROPERTY_KEYS = [
  ...PROCESS_RESOURCE_GLOBAL_PROPERTY_KEYS,
  "runtime_surface",
  "tool_name",
  "exit_kind",
  "tree_rss_kb_peak",
  "tree_cpu_time_ms",
  "sample_count",
  "cli_rss_kb",
  "system_free_memory_kb",
] as const;

const PROPERTY_KEY_WHITELIST: Record<ProcessResourceEventName, readonly string[]> = {
  [PROCESS_RESOURCE_EVENT_NAMES.processWindow]: PERF_PROCESS_WINDOW_PROPERTY_KEYS,
  [PROCESS_RESOURCE_EVENT_NAMES.systemWindow]: PERF_SYSTEM_WINDOW_PROPERTY_KEYS,
  [PROCESS_RESOURCE_EVENT_NAMES.toolExecResource]: PERF_TOOL_EXEC_RESOURCE_PROPERTY_KEYS,
};

/**
 * Privacy red line: property keys must not contain pid / path / workspace / session / task / command semantics.
 * `device_mid` and `mcp_id` do not match this pattern (neither `mid` nor `p_id` is a substring of `pid`).
 */
export const PROCESS_RESOURCE_FORBIDDEN_PROPERTY_KEY_PATTERN =
  /pid|path|workspace|session|task|command/i;

export interface ProcessResourceEventPropertyCheck {
  /** Within the allowlist, the count within the limit, and containing no privacy key. */
  ok: boolean;
  /** The number of properties that will actually be reported (those whose value is undefined are not counted). */
  count: number;
  overLimit: boolean;
  unknownKeys: string[];
  forbiddenKeys: string[];
}

/** Validate whether the property set of a resource event conforms to the allowlist, the property count limit and the privacy red line. */
export function checkProcessResourceEventProperties(
  eventName: ProcessResourceEventName,
  properties: Record<string, string | number | boolean | undefined>,
): ProcessResourceEventPropertyCheck {
  const whitelist = new Set(PROPERTY_KEY_WHITELIST[eventName]);
  const presentKeys = Object.entries(properties)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
  const unknownKeys = presentKeys.filter((key) => !whitelist.has(key));
  const forbiddenKeys = presentKeys.filter((key) =>
    PROCESS_RESOURCE_FORBIDDEN_PROPERTY_KEY_PATTERN.test(key),
  );
  const count = presentKeys.length;
  const overLimit = count > ARMS_CUSTOM_EVENT_PROPERTY_LIMIT;

  return {
    ok: unknownKeys.length === 0 && forbiddenKeys.length === 0 && !overLimit,
    count,
    overLimit,
    unknownKeys,
    forbiddenKeys,
  };
}
