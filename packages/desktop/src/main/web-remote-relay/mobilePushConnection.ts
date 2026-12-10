import {
  mobilePushEventSchema,
  mobilePushRunSchema,
  type MobilePushStatus,
  type MobilePushEvent,
} from "@spark/shared/web-remote-relay";
import type { WebRemoteControlDeviceTransportOptions } from "#src/main/web-remote-relay/contract.js";

export interface MobilePushConnectionContext {
  identity: string;
  status: MobilePushStatus;
  supported: boolean;
  report(event: MobilePushEvent, signal: AbortSignal): Promise<"accepted" | "ignored" | "rejected">;
}
type MobilePushLocale = NonNullable<MobilePushEvent["locale"]>;
/** Read from local settings before every report; enabled is the user's offline push switch. */
export interface MobilePushPreferences {
  enabled: boolean;
  locale: MobilePushLocale;
}
/** Main's sole notification owner; reports only over HTTP, never holds the remote-control WebSocket. */
export class MobilePushConnection {
  private report: MobilePushConnectionContext["report"] | undefined;
  private identity: string | undefined;
  private status: MobilePushStatus = "unknown";
  private generation = 0;
  private lifetime = new AbortController();
  // The report request and the eligibility query abort separately: an account switch aborts only the old report, and must not abort the query signal held by the new identity's report closure along with it.
  private requests = new AbortController();
  private flight: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastEligibility: string | undefined;
  private readonly seen = new Set<string>();
  private readonly runs = new Map<string, { id: string; identity: string }>();
  constructor(
    private readonly resolve: (signal: AbortSignal) => Promise<MobilePushConnectionContext | null>,
    private readonly logger: Pick<
      WebRemoteControlDeviceTransportOptions["logger"],
      "info" | "warn"
    >,
  ) {}
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.refresh(), 60_000);
    this.timer.unref?.();
    void this.refresh();
  }
  invalidate(): void {
    this.generation++;
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.requests.abort();
    this.requests = new AbortController();
    this.identity = undefined;
    this.lastEligibility = undefined;
    this.status = "unknown";
    this.report = undefined;
    this.seen.clear();
    this.runs.clear();
    this.flight = undefined;
  }
  dispose(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.invalidate();
  }
  /** restart is for login-state changes: void in-flight query results of the old login, but never clear the current identity's owner. */
  refresh(options: { restart?: boolean } = {}): Promise<void> {
    if (options.restart) {
      this.generation++;
      this.flight = undefined;
    }
    if (this.flight) return this.flight;
    const generation = this.generation,
      signal = this.lifetime.signal;
    const operation = (async () => {
      const context = await this.resolve(signal);
      if (signal.aborted || generation !== this.generation) return;
      if (!context) {
        this.status = "unavailable";
        this.report = undefined;
        return;
      }
      // Identity is compared only here: repeat login notifications for the same account only refresh eligibility, keeping in-flight requests and the running owner;
      // only an account or environment switch aborts old requests and clears attribution - the old account's execution facts must not go to the new account's report.
      if (this.identity && this.identity !== context.identity) {
        this.requests.abort();
        this.requests = new AbortController();
        this.seen.clear();
        this.runs.clear();
      }
      this.identity = context.identity;
      this.status = context.status;
      this.report = context.supported ? context.report : undefined;
      const eligibility = `${context.supported}:${context.status}`;
      if (this.lastEligibility !== eligibility) {
        this.lastEligibility = eligibility;
        this.logger.info("[mobile-push] eligibility", {
          supported: context.supported,
          status: context.status,
        });
      }
    })()
      .catch(() => {
        if (generation === this.generation) {
          this.status = "unknown";
          this.logger.warn("[mobile-push] eligibility failed", { reason: "lookup_failed" });
        }
      })
      .finally(() => {
        if (this.flight === operation) this.flight = undefined;
      });
    this.flight = operation;
    return operation;
  }
  observeRun(payload: unknown): void {
    const result = mobilePushRunSchema.safeParse(payload);
    if (!result.success || !this.identity) return;
    const run = result.data;
    this.runs.set(`${run.workspace_id}:${run.session_id}`, {
      id: run.run_id,
      identity: this.identity,
    });
    if (this.runs.size > 4096) this.runs.delete(this.runs.keys().next().value!);
  }
  send(payload: unknown, resolvePreferences: () => Promise<MobilePushPreferences>): boolean {
    const parsed = mobilePushEventSchema.safeParse(payload);
    if (!parsed.success) {
      this.logger.warn("[mobile-push] dispatch", { result: "skipped", reason: "invalid_event" });
      return false;
    }
    // The push source is always the desktop host system, never the platform reported by a remote workspace or Host.
    const desktopPlatform =
      process.platform === "win32"
        ? "windows"
        : process.platform === "darwin"
          ? "macos"
          : process.platform === "linux"
            ? "linux"
            : undefined;
    const event: MobilePushEvent = { ...parsed.data, desktop_platform: desktopPlatform };
    const fields = {
      event_id: event.event_id,
      session_id: event.session_id,
      run_id: event.run_id,
      kind: event.kind,
      event_state: event.state,
    };
    let reason: string | undefined;
    const owner = this.runs.get(`${event.workspace_id}:${event.session_id}`);
    const key = `${event.workspace_id}:${event.session_id}:${event.event_id}`;
    if (this.status !== "available") reason = "eligibility_unavailable";
    else if (owner?.identity !== this.identity || owner?.id !== event.run_id)
      reason = "run_owner_mismatch";
    else if (this.seen.has(key)) reason = "duplicate";
    else if (!this.report) reason = "transport_unavailable";
    if (reason) {
      this.logger.info("[mobile-push] dispatch", {
        ...fields,
        result: "skipped",
        reason,
        eligibility: this.status,
      });
      return false;
    }
    // Dedupe before the request starts, and never replay on timeout or lost response; avoids duplicate delivery.
    this.logger.info("[mobile-push] dispatch", { ...fields, result: "http_started" });
    this.seen.add(key);
    if (this.seen.size > 4096) this.seen.delete(this.seen.values().next().value!);
    const report = this.report!;
    const signal = this.requests.signal;
    // Owner and dedupe are confirmed synchronously when the event arrives; the settings read may queue behind the settings write queue,
    // and validating after an await would let the next round's running overwrite the owner, misjudging the previous round's notification as dropped.
    // The user switch is judged in this same read: the settings file is the sole data source, reads wait on the write queue, and the next event after a switch takes effect.
    // When off, neither open nor resolved is reported; the event is already counted in seen, and reopening does not resend.
    void resolvePreferences()
      .then(({ enabled, locale }) => {
        signal.throwIfAborted();
        if (!enabled) return "user_disabled" as const;
        return report({ ...event, locale }, signal);
      })
      .then(
        (status) => {
          if (signal.aborted) return;
          if (status === "user_disabled")
            this.logger.info("[mobile-push] dispatch", {
              ...fields,
              result: "skipped",
              reason: status,
            });
          else this.logger.info("[mobile-push] receipt", { ...fields, status });
        },
        () => {
          this.logger.warn("[mobile-push] receipt", {
            ...fields,
            status: signal.aborted ? "cancelled" : "request_failed",
          });
        },
      );
    return true;
  }
}
