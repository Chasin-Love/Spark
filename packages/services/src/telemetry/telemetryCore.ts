/* oxlint-disable eslint(max-lines) -- the telemetry state lock, deviceMid orchestration and reporting path share the same state file, and splitting would add the risk of lock semantics drifting.*/
import {
  createUuid,
  SPARK_VERSION,
  SPARK_ENV,
  SPARK_TELEMETRY_REPORT_ENDPOINT,
  buildSparkSourceHeadersFromContext,
  rewriteSparkEndpointUrl,
  sanitizeTelemetryEventDetail,
  type TelemetryEventPayload,
  type TelemetryRendererContext,
  type OAuthLoginAttribution,
} from "@spark/shared";
import { mkdir, open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { version } from "node:os";
import { dirname, join } from "node:path";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { getAppConfigDir } from "../paths.js";

const REPORT_ENDPOINT = SPARK_TELEMETRY_REPORT_ENDPOINT;

function sessionCreateEventId(userId: string, sessionId: string): string {
  const bytes = createHash("sha256")
    .update(JSON.stringify(["forge:session_create:v1", userId, sessionId]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const LOCK_RETRY_DELAY_MS = 10;
const LOCK_RETRY_COUNT = 200;
const LOCK_STALE_MS = 5 * 60 * 1000;
const DAILY_ACTIVE_IN_FLIGHT_TTL_MS = 5 * 60 * 1000;
const REPORT_REQUEST_TIMEOUT_MS = 5_000;
const REPORT_RETRY_DELAY_MS = 300;
const REPORT_RATE_LIMIT_RETRY_DELAY_MS = 1_000;
const REPORT_MAX_ATTEMPTS = 2;

interface TelemetryCoreDependencies {
  fetchImpl?: typeof fetch;
  loadUserId?: () => Promise<string>;
  loadAuthorization?: (userId: string) => Promise<string | null>;
  loadMarketingParams?: () => Promise<OAuthLoginAttribution | null>;
  randomUUID?: () => string;
  now?: () => number;
  appVersion?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  releaseChannel?: string;
  osVersion?: string;
  homeDir?: string;
  resolveSparkEndpointOrigin?: () => Promise<string> | string;
  /**
   * The host's live UI language (Desktop Main's currentApplicationLocale).
   * When set it overrides clientLanguage in the renderer context: that is the Intl system language, and after the UI switches to English
   * /api/v1/event/report still sent zh-CN, inconsistent with the X-Client-Language of other requests.
   */
  resolveClientLanguage?: () => string | undefined;
  requestTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  warn?: (message: string) => void;
}

type TelemetryFailureCategory =
  | "network"
  | "timeout"
  | "http_408"
  | "http_429"
  | "http_5xx"
  | "http_4xx"
  | "http_other";

class TelemetryReportError extends Error {
  constructor(
    readonly category: TelemetryFailureCategory,
    readonly retryable: boolean,
    status?: number,
  ) {
    super(
      status === undefined
        ? `Telemetry report failed: ${category}`
        : `Telemetry report failed with status ${status}`,
    );
  }
}

interface TelemetryState {
  lastDailyActiveDate?: string;
  deviceMid?: string;
  dailyActiveInFlight?: {
    date: string;
    startedAt: number;
  };
}

interface TelemetryLockOwner {
  pid: number;
  createdAt: number;
}

const deviceMidCacheByStateFile = new Map<string, Promise<string>>();

function normalizeOsCategory(platform: NodeJS.Platform): string {
  switch (platform) {
    case "darwin":
      return "macos";
    case "win32":
      return "windows";
    default:
      return "linux";
  }
}

function toLocalDateKey(timestamp: number, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(new Date(timestamp));
  const year = parts.find((part) => part.type === "year")?.value ?? "0000";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

function resolveTelemetryStateFile(homeDir?: string): string {
  if (homeDir) {
    return join(homeDir, ".spark", "v2", "telemetry-state.json");
  }
  return join(getAppConfigDir(), "telemetry-state.json");
}

function resolveTelemetryLockFile(homeDir?: string): string {
  if (homeDir) {
    return join(homeDir, ".spark", "v2", "telemetry-state.lock");
  }
  return join(getAppConfigDir(), "telemetry-state.lock");
}

function isFreshDailyActiveInFlight(
  value: TelemetryState["dailyActiveInFlight"],
  date: string,
  timestamp: number,
): boolean {
  if (!value || value.date !== date) {
    return false;
  }

  return timestamp - value.startedAt < DAILY_ACTIVE_IN_FLIGHT_TTL_MS;
}

async function readTelemetryState(homeDir?: string): Promise<TelemetryState> {
  try {
    const raw = await readFile(resolveTelemetryStateFile(homeDir), "utf-8");
    const parsed = JSON.parse(raw) as TelemetryState;
    return typeof parsed === "object" && parsed ? parsed : {};
  } catch {
    return {};
  }
}

async function writeTelemetryState(state: TelemetryState, homeDir?: string): Promise<void> {
  const telemetryStateFile = resolveTelemetryStateFile(homeDir);
  await mkdir(dirname(telemetryStateFile), { recursive: true });
  await writeFile(telemetryStateFile, JSON.stringify(state, null, 2), "utf-8");
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function removeStaleTelemetryLockIfNeeded(
  lockFile: string,
  timestamp: number,
): Promise<boolean> {
  try {
    const metadata = await stat(lockFile);
    if (timestamp - metadata.mtimeMs < LOCK_STALE_MS) {
      const owner = await readTelemetryLockOwner(lockFile);
      if (!owner || isProcessAlive(owner.pid)) {
        return false;
      }
    }

    await unlink(lockFile).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

async function readTelemetryLockOwner(lockFile: string): Promise<TelemetryLockOwner | null> {
  try {
    const raw = await readFile(lockFile, "utf-8");
    const parsed = JSON.parse(raw) as Partial<TelemetryLockOwner>;
    if (
      typeof parsed.pid === "number" &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.createdAt === "number" &&
      Number.isFinite(parsed.createdAt)
    ) {
      return {
        pid: parsed.pid,
        createdAt: parsed.createdAt,
      };
    }
  } catch {
    return null;
  }

  return null;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (
      error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code !== "ESRCH"
    );
  }
}

async function withTelemetryStateLock<T>(
  homeDir: string | undefined,
  run: (state: TelemetryState) => Promise<T>,
): Promise<T> {
  const lockFile = resolveTelemetryLockFile(homeDir);
  await mkdir(dirname(lockFile), { recursive: true });

  for (let attempt = 0; attempt < LOCK_RETRY_COUNT; attempt += 1) {
    try {
      const handle = await open(lockFile, "wx");
      try {
        // Bugfix: an old lock file was just an empty file, and within 5 minutes after a crash it was impossible to tell whether it was an orphan lock.
        // A new lock writes the owner pid, so later processes can safely reclaim a lock that is 'freshly left behind but whose holder process has exited'.
        await handle.writeFile(
          JSON.stringify({
            pid: process.pid,
            createdAt: Date.now(),
          }),
          "utf-8",
        );
        const state = await readTelemetryState(homeDir);
        return await run(state);
      } finally {
        await handle.close();
        await unlink(lockFile).catch(() => {});
      }
    } catch (error) {
      const isLockConflict =
        error instanceof Error &&
        "code" in error &&
        (error as NodeJS.ErrnoException).code === "EEXIST";
      if (!isLockConflict) {
        throw error;
      }

      // Bugfix: after a crash/forced quit telemetry-state.lock may remain on disk, and every later startup would hang straight until timeout.
      // Here an obviously expired orphan lock is identified by mtime and reclaimed automatically, so a stale empty file in the user directory cannot lock reporting forever.
      const removedStaleLock = await removeStaleTelemetryLockIfNeeded(lockFile, Date.now());
      if (removedStaleLock) {
        continue;
      }

      await sleep(LOCK_RETRY_DELAY_MS);
    }
  }

  throw new Error("Telemetry state lock timeout");
}

export interface EnsureTelemetryDeviceMidOptions {
  homeDir?: string;
  randomUUID?: () => string;
}

function rememberDeviceMid(telemetryStateFile: string, deviceMid: string): string {
  deviceMidCacheByStateFile.set(telemetryStateFile, Promise.resolve(deviceMid));
  return deviceMid;
}

/** The caller must already hold telemetry-state.lock; generate and write back only when deviceMid is missing from state. */
async function ensureDeviceMidInLockedState(
  state: TelemetryState,
  options: EnsureTelemetryDeviceMidOptions,
): Promise<string> {
  const telemetryStateFile = resolveTelemetryStateFile(options.homeDir);
  if (state.deviceMid) {
    return rememberDeviceMid(telemetryStateFile, state.deviceMid);
  }

  // device_mid is generated independently and no longer reuses the first event's eventId: so that it expresses a 'device identifier' rather than
  // 'one particular report', and keeps the same value as the same field read on the ARMS side (desktopDeviceMid).
  const deviceMid = (options.randomUUID ?? createUuid)();
  state.deviceMid = deviceMid;
  await writeTelemetryState(state, options.homeDir);
  return rememberDeviceMid(telemetryStateFile, deviceMid);
}

/**
 * Ensure deviceMid exists in telemetry-state.json and return it.
 *
 * Bug root cause: the host where the remote forge-server runs has no Desktop main process, and in the past no process would write
 * telemetry-state.json there; buildSparkSourceHeaders() only read and did not generate, so requests sent from the remote to the Spark endpoint
 * always lacked X-Device-Mid, billing/balance was rejected by the server as a parameter error, and Start Plan was judged not activated in a remote
 * workspace. Here the ensure logic inside telemetry reporting is extracted into an independent entry, for the remote server to call at startup:
 * the same file, the same field and the same telemetry-state.lock, getting the same device identity as the same-machine CLI.
 */
export function ensureTelemetryDeviceMid(
  options: EnsureTelemetryDeviceMidOptions = {},
): Promise<string> {
  const telemetryStateFile = resolveTelemetryStateFile(options.homeDir);
  const cached = deviceMidCacheByStateFile.get(telemetryStateFile);
  if (cached) {
    return cached;
  }

  // Bugfix: high-frequency telemetry such as message_completion / agent_step used to grab telemetry-state.lock on every event,
  // and even with deviceMid already on disk it would max out the 2-second lock wait in burst scenarios. Here the read promise of
  // deviceMid is cached per state file, entering the file lock only on the first miss or first read.
  const pending = withTelemetryStateLock(options.homeDir, async (state) =>
    ensureDeviceMidInLockedState(state, options),
  ).catch((error) => {
    if (deviceMidCacheByStateFile.get(telemetryStateFile) === pending) {
      deviceMidCacheByStateFile.delete(telemetryStateFile);
    }
    throw error;
  });
  deviceMidCacheByStateFile.set(telemetryStateFile, pending);
  return pending;
}

export function createTelemetryCore(dependencies: TelemetryCoreDependencies = {}) {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const loadUserId = dependencies.loadUserId ?? (async () => "");
  const loadMarketingParams = dependencies.loadMarketingParams ?? (async () => null);
  const telemetryLogger = createServiceLogger("telemetry-core");
  const warn = dependencies.warn ?? ((message: string) => telemetryLogger.warn(undefined, message));
  let didWarnMarketingParamsLoadFailure = false;
  const randomUUID = dependencies.randomUUID ?? (() => createUuid());
  const now = dependencies.now ?? Date.now;
  const appVersion = dependencies.appVersion ?? SPARK_VERSION;
  const platform = dependencies.platform ?? process.platform;
  const osVersion = dependencies.osVersion ?? version();
  const requestTimeoutMs = dependencies.requestTimeoutMs ?? REPORT_REQUEST_TIMEOUT_MS;
  const retrySleep = dependencies.sleep ?? sleep;
  const pendingReports = new Set<Promise<void>>();
  const deviceMidOptions: EnsureTelemetryDeviceMidOptions = {
    homeDir: dependencies.homeDir,
    randomUUID,
  };

  function classifyHttpFailure(status: number): TelemetryReportError {
    if (status === 408) {
      return new TelemetryReportError("http_408", true, status);
    }
    if (status === 429) {
      return new TelemetryReportError("http_429", true, status);
    }
    if (status >= 500 && status <= 599) {
      return new TelemetryReportError("http_5xx", true, status);
    }
    if (status >= 400 && status <= 499) {
      return new TelemetryReportError("http_4xx", false, status);
    }
    return new TelemetryReportError("http_other", false, status);
  }

  async function sendReportAttempt(
    endpoint: string,
    body: string,
    headers: Record<string, string>,
    userId: string,
  ): Promise<void> {
    let authorization: string | null = null;
    try {
      authorization = (await dependencies.loadAuthorization?.(userId)) ?? null;
    } catch {
      // When credentials are unreadable, report anonymously, print no raw exception, and do not block business events.
    }
    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), requestTimeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...headers,
          ...(authorization ? { Authorization: authorization } : {}),
        },
        // Do not forward an identity-bearing report to the server redirect target.
        redirect: "error",
        body,
        signal: abortController.signal,
      });
    } catch {
      throw new TelemetryReportError(abortController.signal.aborted ? "timeout" : "network", true);
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      throw classifyHttpFailure(response.status);
    }
  }

  async function sendReport(
    payload: TelemetryEventPayload,
    rendererContext: TelemetryRendererContext,
    eventId: string,
    userId: string,
    deviceMid: string,
  ): Promise<void> {
    // When the build-time event reporting endpoint is not configured, do not report (see docs/desktop/build-time-optional-capabilities.md)
    if (!REPORT_ENDPOINT) return;
    // The client_language in the body is from the same source as X-Client-Language, both taking the UI language at send time.
    const hostClientLanguage = dependencies.resolveClientLanguage?.()?.trim();
    const context = hostClientLanguage
      ? { ...rendererContext, clientLanguage: hostClientLanguage }
      : rendererContext;
    let marketingParams: OAuthLoginAttribution | null = null;
    try {
      marketingParams = await loadMarketingParams();
    } catch {
      // Reason for the fix: marketing attribution is only additional context for telemetry, and corrupt or temporarily unreadable credentials
      // should not block the original event; the same core warns only once, to avoid high-frequency telemetry flooding the screen.
      if (!didWarnMarketingParamsLoadFailure) {
        didWarnMarketingParamsLoadFailure = true;
        // A credential backend exception may carry local paths or stacks; the production log keeps only a fixed, redacted degradation event.
        warn("Telemetry marketing attribution load failed; continuing without attribution");
      }
    }
    const requestBody = JSON.stringify({
      event_id: eventId,
      client_timezone: context.clientTimezone,
      client_language: context.clientLanguage,
      element_name: payload.elementName,
      event_region: payload.eventRegion,
      event_type: payload.eventType,
      event_text: payload.eventText ?? "",
      // Reason for the fix: Host/Main or an old Renderer can bypass UI sanitizing, so the final egress uniformly forbids raw error text and login URL secrets.
      event_extra_detail: sanitizeTelemetryEventDetail(
        payload.elementName,
        payload.eventExtraDetail,
      ),
      user_id: userId,
      screen_resolution: context.screenResolution,
      app_version: appVersion,
      device_os_category: normalizeOsCategory(platform),
      device_os_version: osVersion,
      device_mid: deviceMid,
      mac_id: "",
      marketing_params: JSON.stringify(marketingParams ?? {}),
      ...(payload.talkId ? { talk_id: payload.talkId } : {}),
      ...(payload.messageId ? { message_id: payload.messageId } : {}),
    });

    const endpoint = String(
      rewriteSparkEndpointUrl(
        REPORT_ENDPOINT,
        (await dependencies.resolveSparkEndpointOrigin?.()) ?? REPORT_ENDPOINT,
      ),
    );

    const headers = buildSparkSourceHeadersFromContext({
      appVersion,
      platform,
      arch: dependencies.arch ?? process.arch,
      osVersion,
      releaseChannel: dependencies.releaseChannel ?? SPARK_ENV,
      clientLanguage: context.clientLanguage,
      clientTimezone: context.clientTimezone,
      deviceMid,
      endpointOrigin: new URL(endpoint).origin,
    });
    const startedAt = Date.now();
    let lastError: TelemetryReportError | null = null;
    let attempts = 0;
    for (let attempt = 1; attempt <= REPORT_MAX_ATTEMPTS; attempt += 1) {
      attempts = attempt;
      try {
        await sendReportAttempt(endpoint, requestBody, headers, userId);
        return;
      } catch (error) {
        lastError =
          error instanceof TelemetryReportError ? error : new TelemetryReportError("network", true);
        if (!lastError.retryable || attempt === REPORT_MAX_ATTEMPTS) {
          break;
        }

        // Reason for the fix: the public /event/report used to drop the event outright on a transient network fault. Here only redacted
        // attempt metadata is recorded and retries are bounded, and writing the payload, response body or raw error into production logs is forbidden.
        telemetryLogger.debug(
          undefined,
          `retry event=${payload.elementName} eventId=${eventId} attempt=${attempt} category=${lastError.category}`,
        );
        await retrySleep(
          lastError.category === "http_429"
            ? REPORT_RATE_LIMIT_RETRY_DELAY_MS
            : REPORT_RETRY_DELAY_MS,
        );
      }
    }

    const finalError = lastError ?? new TelemetryReportError("network", true);
    warn(
      `Telemetry report failed; event=${payload.elementName} eventId=${eventId} attempts=${attempts} category=${finalError.category} elapsedMs=${Date.now() - startedAt}`,
    );
    throw finalError;
  }

  function trackReport(report: Promise<void>): Promise<void> {
    const tracked = report.finally(() => pendingReports.delete(tracked));
    pendingReports.add(tracked);
    return tracked;
  }

  async function flushPendingReports({ timeoutMs }: { timeoutMs: number }): Promise<void> {
    let timedOut = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timeout = setTimeout(() => {
        timedOut = true;
        resolve();
      }, timeoutMs);
    });

    try {
      // Reason for the fix: if the exit drain took only one snapshot of the Set, it would miss IPC
      // reports that entered Main during the barrier wait. After each batch settles, re-read the set, until it is empty or the same total deadline is hit.
      while (!timedOut && pendingReports.size > 0) {
        await Promise.race([Promise.allSettled(pendingReports), deadline]);
      }
    } finally {
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
    }

    if (pendingReports.size > 0) {
      warn(`Telemetry flush timed out; pending=${pendingReports.size}`);
    }
  }

  return {
    reportEvent(input: {
      context: TelemetryRendererContext;
      elementName: string;
      eventRegion: string;
      eventType: string;
      eventText?: string;
      eventExtraDetail: Record<string, string>;
      userId?: string;
      talkId?: string;
      messageId?: string;
    }): Promise<void> {
      return trackReport(
        (async () => {
          const userId = input.userId ?? (await loadUserId());
          // A repeated callback / cross-host re-report of the same Session must keep the event identity; a random ID cannot be generated each time.
          // UUIDv8 expresses an application-defined SHA-256 mapping, and a change of source or device does not produce a new creation event.
          const eventId =
            input.elementName === "session_create" && input.talkId
              ? sessionCreateEventId(userId, input.talkId)
              : randomUUID();
          const deviceMid = await ensureTelemetryDeviceMid(deviceMidOptions);

          await sendReport(
            {
              elementName: input.elementName,
              eventRegion: input.eventRegion,
              eventType: input.eventType,
              eventText: input.eventText,
              eventExtraDetail: input.eventExtraDetail,
              userId,
              talkId: input.talkId,
              messageId: input.messageId,
            },
            input.context,
            eventId,
            userId,
            deviceMid,
          );
        })(),
      );
    },

    reportAppLaunch(context: TelemetryRendererContext): Promise<void> {
      return trackReport(
        (async () => {
          const eventId = randomUUID();
          const userId = await loadUserId();
          const deviceMid = await ensureTelemetryDeviceMid(deviceMidOptions);

          await sendReport(
            {
              elementName: "app_launch",
              eventRegion: "app",
              eventType: "view",
              eventExtraDetail: { ui_mode: context.uiMode ?? "unknown" },
              userId,
            },
            context,
            eventId,
            userId,
            deviceMid,
          );
        })(),
      );
    },

    reportAppDailyActive(context: TelemetryRendererContext): Promise<void> {
      return trackReport(
        (async () => {
          const timestamp = now();
          const today = toLocalDateKey(timestamp, context.clientTimezone);
          const userId = await loadUserId();
          const pendingReport = await withTelemetryStateLock(
            dependencies.homeDir,
            async (state) => {
              if (state.lastDailyActiveDate === today) {
                return null;
              }

              if (isFreshDailyActiveInFlight(state.dailyActiveInFlight, today, timestamp)) {
                return null;
              }

              const eventId = randomUUID();
              const deviceMid = await ensureDeviceMidInLockedState(state, deviceMidOptions);
              // Bugfix: reportAppDailyActive used to execute the network request while holding the lock.
              // Once startup-time app_launch / app_daily_active / reportEvent run concurrently, later calls stay stuck outside the lock,
              // and finally reliably print 'Telemetry state lock timeout'. Here it is changed to write the in-flight marker under a short lock,
              // send the network request outside the lock, and commit the completed state under a short lock after success, keeping cross-instance dedup without locking up the whole telemetry channel.
              state.dailyActiveInFlight = {
                date: today,
                startedAt: timestamp,
              };
              await writeTelemetryState(state, dependencies.homeDir);
              return { eventId, deviceMid };
            },
          );

          if (!pendingReport) {
            return;
          }

          try {
            await sendReport(
              {
                elementName: "app_daily_active",
                eventRegion: "app",
                eventType: "view",
                eventExtraDetail: { ui_mode: context.uiMode ?? "unknown" },
                userId,
              },
              context,
              pendingReport.eventId,
              userId,
              pendingReport.deviceMid,
            );
          } catch (error) {
            await withTelemetryStateLock(dependencies.homeDir, async (state) => {
              if (state.dailyActiveInFlight?.date === today) {
                delete state.dailyActiveInFlight;
                await writeTelemetryState(state, dependencies.homeDir);
              }
            });
            throw error;
          }

          await withTelemetryStateLock(dependencies.homeDir, async (state) => {
            state.lastDailyActiveDate = today;
            if (state.dailyActiveInFlight?.date === today) {
              delete state.dailyActiveInFlight;
            }
            await writeTelemetryState(state, dependencies.homeDir);
          });
        })(),
      );
    },

    // Accept the full delivery Promise that upstream has received but not yet started HTTP reporting for, sharing the existing pending and exit budget.
    trackPendingReport: trackReport,
    flushPendingReports,
  };
}
