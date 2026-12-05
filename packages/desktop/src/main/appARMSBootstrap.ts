import { wrapStartupReporterRequest } from "./startupTelemetryDelivery.js";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import armsRum from "@arms/rum-electron";
import { SPARK_AGENT_LIFECYCLE_LOG_MARKER } from "@spark/shared/process-diagnostic";
import {
  SPARK_ARMS_RUM_ENDPOINT,
  SPARK_TELEMETRY_REPORT_ENDPOINT,
  SPARK_VERSION,
  mapSparkEnvToArmsRumEnv,
} from "@spark/shared";
import { ARMS_BROWSER_COLLECTORS, parseArmsViewName } from "../shared/armsRumShared.js";
import { redactArmsEventBatch } from "./armsEventRedaction.js";
import { ensureDesktopDeviceMidSync } from "./desktopDeviceMid.js";
import { ingestArmsApiEventsFromBatch } from "./desktopNetworkTelemetry.js";
import { desktopRuntimeEnv, runtimeApplicationName } from "./desktopRuntimeEnv.js";
import { summarizeLongTaskAttribution } from "./longTaskAttributionSummary.js";
import { logger } from "./logger.js";

function reportEndpointKey(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? `${url.origin}${url.pathname}`
      : undefined;
  } catch {
    return undefined;
  }
}

const reportEndpoints = new Set(
  [SPARK_ARMS_RUM_ENDPOINT, SPARK_TELEMETRY_REPORT_ENDPOINT]
    .map(reportEndpointKey)
    .filter((value): value is string => value !== undefined),
);

function shouldExcludeArmsEvent(event: Record<string, unknown>): boolean {
  if (event.event_type === "api" || (event.event_type === "resource" && event.type === "api")) {
    // A report request re-collected by the API collector would pollute network statistics; exclude by full origin/path before aggregation.
    return [event.url, event.name].some((value) => {
      const key = reportEndpointKey(value);
      return key !== undefined && reportEndpoints.has(key);
    });
  }
  if (
    event.event_type !== "exception" ||
    event.type !== "error" ||
    typeof event.message !== "string"
  ) {
    return false;
  }
  // Only the telemetry transport layer's fixed error copy is excluded; business request failures and telemetry programming errors must not be swallowed.
  if (
    /^Telemetry report failed(?:: (?:network|timeout)| with status [1-5]\d{2})$/u.test(
      event.message,
    )
  ) {
    return true;
  }
  if (event.source === "console.error") {
    // Node prints SQLite's experimental notice via console.error, so the SDK picks the warning up as a JS error.
    // Match exactly only after stripping Node's process id and the fixed notice line; logs mixed with database errors must still be kept.
    const sqliteWarning = "SQLite is an experimental feature and might change at any time";
    const warningText = event.message
      .replace(/^\(node:\d+\)\s+/u, "")
      .replace(
        /\s+\(Use `[^`\r\n]+ --trace-warnings \.\.\.` to show where the warning was created\)$/u,
        "",
      );
    if (
      warningText === `ExperimentalWarning: ${sqliteWarning}` ||
      (event.name === "ExperimentalWarning" && event.message === sqliteWarning)
    ) {
      return true;
    }
  }
  // A tab lifecycle misalignment would keep printing the same console noise on later IPC; only the report copy is filtered,
  // while local logs and real uncaught exceptions are kept, and registration/scope problems remain fixed by the browser lifecycle.
  return (
    event.source === "console.error" &&
    (event.message.includes(SPARK_AGENT_LIFECYCLE_LOG_MARKER) ||
      /^browser tab '(?:browser|iab-tab):[^'\r\n]+' is unavailable for renderer scope$/u.test(
        event.message,
      ))
  );
}

// LoAF long-task event snapshots (the SDK-collected top-5 attribution) do not land in SLS by default; here they are written into
// event.properties so the attribution summary (top duration/share/invokerType) is queryable. Raw script names/URLs are not reported.
function enrichLongTaskAttribution(events: Array<Record<string, unknown>>): void {
  for (const event of events) {
    if (event.event_type !== "longTask") {
      continue;
    }
    const summary = summarizeLongTaskAttribution(event.snapshots, event.duration);
    if (!summary) {
      continue;
    }
    const existingProps =
      event.properties && typeof event.properties === "object"
        ? (event.properties as Record<string, unknown>)
        : {};
    event.properties = { ...existingProps, ...summary };
  }
}

function isCrashReporterEvent(event: Record<string, unknown>): boolean {
  return (
    event.event_type === "exception" && event.type === "crash" && event.source === "crashReporter"
  );
}

function normalizeExecutableName(value: unknown): string {
  return typeof value === "string"
    ? value
        .trim()
        .toLowerCase()
        .replace(/\.exe$/i, "")
    : "";
}

function hasProductExecutable(
  event: Record<string, unknown>,
  applicationName: string,
  runtimeExecutableName?: string,
): boolean {
  // Why: the app name does not equal the real binary name of every run form; dev uses Electron,
  // and Linux Preview uses zcode-preview. Both must match exactly and must not be relaxed to a prefix, or helper dumps would mix in.
  const expectedNames = new Set(
    [applicationName, runtimeExecutableName].map(normalizeExecutableName).filter(Boolean),
  );
  if (expectedNames.size === 0 || !Array.isArray(event.binary_images)) {
    return false;
  }
  return event.binary_images.some((image) => {
    if (!image || typeof image !== "object") {
      return false;
    }
    return expectedNames.has(normalizeExecutableName((image as Record<string, unknown>).name));
  });
}

type NativeDumpProcessRole = "main" | "renderer" | "utility" | "gpu" | "host" | "agent" | "unknown";

const nativeDumpProcessRoleAliases: Record<string, NativeDumpProcessRole> = {
  main: "main",
  browser: "main",
  main_process: "main",
  renderer: "renderer",
  utility: "utility",
  utility_host: "utility",
  gpu: "gpu",
  host: "host",
  agent: "agent",
};

function readNativeDumpProcessRole(event: Record<string, unknown>): NativeDumpProcessRole {
  const metadata =
    event.meta && typeof event.meta === "object"
      ? (event.meta as Record<string, unknown>)
      : undefined;
  // Why: a generic process_role may be injected by event properties or middleware and does not prove it came from a Crashpad dump.
  // Only meta.process_type, extracted from the structured annotation RVA by the dependency patch and written back, is trusted, avoiding helper
  // dumps marked by an unstructured main being promoted to app_native_process and polluting Native Crash / Crash-Free.
  const processType = metadata?.process_type;
  if (typeof processType === "string") {
    return nativeDumpProcessRoleAliases[processType.trim().toLowerCase()] ?? "unknown";
  }
  return "unknown";
}

export function filterAndEnrichNativeCrashEvents(
  events: Array<Record<string, unknown>>,
  applicationName: string,
  runtimeExecutableName?: string,
): Array<Record<string, unknown>> {
  return events.filter((event) => {
    if (!isCrashReporterEvent(event)) {
      return true;
    }
    if (!hasProductExecutable(event, applicationName, runtimeExecutableName)) {
      return false;
    }
    const existingProperties =
      event.properties && typeof event.properties === "object"
        ? (event.properties as Record<string, unknown>)
        : {};
    const nativeDumpProcessRole = readNativeDumpProcessRole(event);
    // Root cause: binary_images can only prove a dump came from the product binary; it cannot distinguish the main process,
    // renderer, utility, or host sharing the same executable on Linux/Windows. Unknown roles keep their original
    // crashReporter events but must not enter app_native_process, or a helper crash loop would be
    // counted as an app native crash and drag down Crash-Free. Only dumps explicitly marked main enter the product KPI.
    event.properties = {
      ...existingProperties,
      telemetry_schema_version: "2",
      // Bugfix: an SDK retry may pass the same event through beforeReport again; the incident ID must be kept for dedup.
      crash_id:
        typeof existingProperties.crash_id === "string"
          ? existingProperties.crash_id
          : randomUUID(),
      crash_scope:
        nativeDumpProcessRole === "main" ? "app_native_process" : "native_dump_unattributed",
      crash_cause: "native_crash",
      crash_source: "crash_reporter_dump",
      native_dump_process_role: nativeDumpProcessRole,
    };
    return true;
  });
}

// Bugfix: the product backend may use production, but a Desktop started from source is still a local dev run;
// the ARMS environment must be marked local by run form first, keeping dev data out of prod.
const armsRumEnv = mapSparkEnvToArmsRumEnv(desktopRuntimeEnv);

// The ARMS user.id field is forcibly rewritten by the SDK to an internal random value (config.user.id is explicitly skipped when events merge,
// so it cannot be injected), while user.name is not masked. Here device_mid is written into user.name so RUM logs can be correlated
// by device dimension. device_mid reuses the same persisted UUID as telemetry-state.json (same source as the data warehouse / preload injection,
// and ensureDesktopDeviceMidSync is idempotent and does not write to disk repeatedly).
// Note: renderer events are forwarded to the main process via ArmsEventBridge, then repackaged and reported by the main-process client
// with the "main-process config", so setting it once in the main-process init covers all reports from both main and renderer.
const armsDeviceMid = ensureDesktopDeviceMidSync();

// Why: armsRum.init() returns a Promise; without awaiting it, web-contents-created / renderer injection may land later than the first window's dom-ready, causing zero reports.
// armsInitPromise must be awaited before app.whenReady() creates the BrowserWindow (see index.ts).
// The SDK's sendCustom only means enqueued; the original request does not check the HTTP status.
// Wrap the transport when installing via the public useReporter at init, keeping the original SDK's filtering and serialization chain.
// Telemetry master switch: without a configured endpoint the SDK stays fully off and is
// never initialized. Initializing with enable=false still ran SDK setup (crash collector,
// storage) and failed on a fresh empty profile, logging "[arms] electron init failed" and
// rejecting the startup path. Skipping init is the designed "everything off" behavior.
export const armsRumConfigured = SPARK_ARMS_RUM_ENDPOINT !== "";

/** True once the SDK finished init successfully; user-identity sync must not touch an
 *  uninitialized SDK. */
export let armsRumInitialized = false;

function patchReporterForStartupDelivery(): void {
  const useReporter = armsRum.client.useReporter.bind(armsRum.client);
  armsRum.client.useReporter = (reporter) => {
    const request = reporter.request.bind(reporter);
    reporter.request = wrapStartupReporterRequest(request, {
      acknowledged: (eventIds, delivery) =>
        logger.info("[database-startup] telemetry delivery", { eventIds, delivery }),
    });
    useReporter(reporter);
  };
}

export const armsInitPromise: Promise<void> = !armsRumConfigured
  ? (logger.info("[arms] no endpoint configured, RUM stays off (local-only mode)"),
    Promise.resolve())
  : (patchReporterForStartupDelivery(),
    armsRum
  .init({
    enable: SPARK_ARMS_RUM_ENDPOINT !== "",
    version: SPARK_VERSION,
    endpoint: SPARK_ARMS_RUM_ENDPOINT,
    env: armsRumEnv,
    // The Browser SDK is injected by the SDK via executeJavaScript at dom-ready; do not manually init in preload/renderer again, or collection would duplicate.
    autoInject: true,
    browserCollectors: { ...ARMS_BROWSER_COLLECTORS },
    app: {
      name: runtimeApplicationName,
      version: SPARK_VERSION,
      env: armsRumEnv,
      type: "electron",
      framework: "react",
    },
    user: {
      name: armsDeviceMid,
    },
    // Session sampling: must be 1, otherwise ARMS default whole-session events like PV/perf/webvitals get dropped (at dev 0.1, about 90% of page performance is invisible).
    sessionConfig: {
      sampleRate: 1,
    },
    // An Electron desktop is a single-page file:// / dev-server full-page load with no History routing; false lets the SDK's default "full page load" perf collection run.
    spaMode: false,
    parseViewName: parseArmsViewName,
    collectors: {
      jsError: true,
      consoleError: true,
      crash: true,
      application: true,
      api: true,
      rpc: true,
    },
    // Main-process collectors: the Electron side; for the renderer side see browserCollectors + autoInject.
    // SDK tracing.sample takes 0-100 (a percentage); 0.1 means 0.1% sampling, which almost never hits.
    tracing: {
      enable: true,
      sample: armsRumEnv === "prod" ? 0.1 : 1,
    },
    // Full HTTP-link timing comes from ARMS api batches; both production and local runs ingest, and local runs additionally print a batch summary.
    beforeReport: (payload: { events?: Array<Record<string, unknown>> }) => {
      // Bugfix: the crash collector scans the shared dump directory, and dumps from external descendant processes may mix in.
      // Keep only native crashes containing the current product executable; filtering only walks existing batch metadata and adds no IO.
      const events = filterAndEnrichNativeCrashEvents(
        (payload?.events ?? []).filter((event) => !shouldExcludeArmsEvent(event)),
        runtimeApplicationName,
        basename(process.execPath),
      );
      payload.events = events;
      if (events.length === 0) {
        // The SDK stops sending only when it receives an empty return value; merely clearing events still uploads an empty batch.
        return null;
      }
      ingestArmsApiEventsFromBatch(events);
      enrichLongTaskAttribution(events);
      // The privacy narrowing must come after ingest and the attribution summary: network aggregation follows its own interface normalization rules,
      // The longTask summary needs the raw snapshots; only the final copy leaving this machine is redacted.
      redactArmsEventBatch(events);
      if (desktopRuntimeEnv === "development") {
        const perfEvents = events.filter(
          (event) => String(event.type ?? "").toLowerCase() === "perf",
        );
        const summary = events
          .map((event) => {
            const eventType = String(event.event_type ?? "?");
            const subType = String(event.type ?? "");
            const name = String(event.name ?? "");
            if (subType === "perf") {
              return `${eventType}:perf`;
            }
            return `${eventType}:${name || subType || "?"}`;
          })
          .join(", ");
        logger.info(
          `[arms] beforeReport batch=${events.length} perf=${perfEvents.length}${summary ? ` [${summary}]` : ""}`,
        );
      }
      return payload;
    },
  })
  .then(() => {
    armsRumInitialized = true;
    logger.info(`[arms] electron initialized env=${armsRumEnv} version=${SPARK_VERSION}`);
  })
  .catch((error) => {
    // Telemetry must never break startup: log once (with a real serialized error) and
    // resolve, so the boot sequence after the await still runs and no unhandledRejection
    // double-report follows.
    logger.error("[arms] electron init failed, RUM disabled for this run:", error);
  }));
