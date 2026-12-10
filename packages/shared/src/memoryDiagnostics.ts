/**
 * The shared pure logic of in-process memory local diagnostic logs.
 *
 * The four kinds of processes, main / renderer / host / agent CLI, each sample on their own, but the write-to-disk gate, the line format and the counter registry
 * have only this one implementation, to avoid four places each writing their own set of thresholds. This file does not depend on Node / DOM APIs.
 */

export type MemorySampleRole = "main" | "renderer" | "utility_host" | "agent_node";

export const CLI_MEMORY_DIAGNOSTIC_DIRECTORY = "memory-diagnostics";
export const CLI_MEMORY_MAX_FILES = 16;
export const CLI_MEMORY_MAX_FILE_BYTES = 64 * 1024;
export const CLI_MEMORY_MAX_SAMPLES = 8;
export const CLI_MEMORY_MAX_ALLOCATIONS = 32;
export const CLI_MEMORY_MAX_STACK_DEPTH = 8;
export const CLI_MEMORY_FILE_PATTERN = /^memory-[0-9]+-[a-f0-9-]{36}\.jsonl$/;
const CLI_MEMORY_DEGRADATION_REASONS = [
  "start-budget",
  "start-failed",
  "profile-budget",
  "profile-node-limit",
  "heap-pressure",
  "write-backpressure",
  "profile-error",
] as const;
const CLI_MEMORY_COUNTER_KEYS = [
  "sessions",
  "eventRows",
  "eventEvicted",
  "eventTransientRetained",
  "v4.publishers",
  "v4.detachedLive",
  "v4.detachedTerminal",
  "v4.rawSeqStates",
  "v4.hydrations",
  "v4.historyOpenings",
  "v4.binaryCacheEntries",
  "v4.binaryCacheBytes",
] as const;
const CLI_MEMORY_FIELDS = [
  "rss",
  "heapUsed",
  "heapTotal",
  "external",
  "arrayBuffers",
  "heapLimit",
] as const;

export interface CliMemoryReading {
  at: number;
  rss: number;
  heapUsed: number;
  heapTotal: number;
  external: number;
  arrayBuffers: number;
  heapLimit: number;
  counters: Record<string, number>;
}

export interface CliMemoryAllocation {
  bytes: number;
  stack: Array<{ name: string; line: number; column: number }>;
}

export interface CliMemoryDiagnostic {
  format: "forge-cli-memory-v1";
  timestamp: number;
  instanceId: string;
  pid: number;
  version: string;
  commit: string;
  node: string;
  v8: string;
  bundleSha256: string;
  sampler: {
    state: "active" | "unsupported" | "budget-exceeded" | "error";
    intervalBytes: number;
    windowStartedAt: number;
    profileCapturedAt: number;
    durationMs: number;
    degradation?: {
      reason: (typeof CLI_MEMORY_DEGRADATION_REASONS)[number];
      at: number;
      durationMs: number;
    };
  };
  samples: CliMemoryReading[];
  allocations: CliMemoryAllocation[];
}

/**
 * A diagnostic upload projects only the counts and the packaging location, and generic stack/body redaction must not wipe out the valid allocation evidence wholesale.
 * Unknown fields are all dropped; paths, source code, messages or environment variables in the on-disk file are not trusted.
 */
export function sanitizeCliMemoryDiagnostic(value: unknown): CliMemoryDiagnostic | null {
  const record = (candidate: unknown): Record<string, unknown> | null =>
    candidate !== null && typeof candidate === "object" && !Array.isArray(candidate)
      ? (candidate as Record<string, unknown>)
      : null;
  const number = (candidate: unknown): number =>
    typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0 ? candidate : 0;
  const token = (candidate: unknown): string =>
    typeof candidate === "string" && /^[a-zA-Z0-9._-]{1,80}$/.test(candidate) ? candidate : "";
  const raw = record(value);
  if (!raw || raw.format !== "forge-cli-memory-v1" || !Array.isArray(raw.samples)) return null;
  const sampler = record(raw.sampler);
  if (
    !sampler ||
    !["active", "unsupported", "budget-exceeded", "error"].includes(String(sampler.state))
  )
    return null;
  const samples: CliMemoryReading[] = [];
  for (const item of raw.samples.slice(-CLI_MEMORY_MAX_SAMPLES)) {
    const row = record(item);
    if (!row) continue;
    const counters: Record<string, number> = {};
    const rawCounters = record(row.counters);
    for (const key of CLI_MEMORY_COUNTER_KEYS) {
      if (rawCounters && typeof rawCounters[key] === "number")
        counters[key] = number(rawCounters[key]);
    }
    const sample = { at: number(row.at), counters } as CliMemoryReading;
    for (const key of CLI_MEMORY_FIELDS) sample[key] = number(row[key]);
    samples.push(sample);
  }
  const allocations: CliMemoryAllocation[] = [];
  if (Array.isArray(raw.allocations)) {
    for (const item of raw.allocations.slice(0, CLI_MEMORY_MAX_ALLOCATIONS)) {
      const row = record(item);
      if (!row || !Array.isArray(row.stack)) continue;
      const stack: CliMemoryAllocation["stack"] = [];
      for (const itemFrame of row.stack.slice(-CLI_MEMORY_MAX_STACK_DEPTH)) {
        const frame = record(itemFrame);
        if (!frame) continue;
        stack.push({
          name:
            typeof frame.name === "string" && /^[a-zA-Z0-9_$.[\]<>-]{0,64}$/.test(frame.name)
              ? frame.name
              : "",
          line: number(frame.line),
          column: number(frame.column),
        });
      }
      allocations.push({ bytes: number(row.bytes), stack });
    }
  }
  const degradation = record(sampler.degradation);
  const reason = CLI_MEMORY_DEGRADATION_REASONS.find((item) => item === degradation?.reason);
  return {
    format: "forge-cli-memory-v1",
    timestamp: number(raw.timestamp),
    instanceId:
      typeof raw.instanceId === "string" && /^[a-f0-9-]{36}$/.test(raw.instanceId)
        ? raw.instanceId
        : "",
    pid: number(raw.pid),
    version: token(raw.version),
    commit: token(raw.commit),
    node: token(raw.node),
    v8: token(raw.v8),
    bundleSha256:
      typeof raw.bundleSha256 === "string" && /^[a-f0-9]{64}$/.test(raw.bundleSha256)
        ? raw.bundleSha256
        : "",
    sampler: {
      state: sampler.state as CliMemoryDiagnostic["sampler"]["state"],
      intervalBytes: number(sampler.intervalBytes),
      windowStartedAt: number(sampler.windowStartedAt),
      profileCapturedAt: number(sampler.profileCapturedAt),
      durationMs: number(sampler.durationMs),
      ...(degradation && reason
        ? {
            degradation: {
              reason,
              at: number(degradation.at),
              durationMs: number(degradation.durationMs),
            },
          }
        : {}),
    },
    samples,
    allocations,
  };
}

export type MemorySampleWriteReason = "first" | "changed" | "heartbeat";

export interface MemorySampleFields {
  rssKb?: number;
  heapUsedKb?: number;
  heapTotalKb?: number;
  externalKb?: number;
  arrayBuffersKb?: number;
}

export interface MemorySample extends MemorySampleFields {
  role: MemorySampleRole;
  /** `<provider>.<key>` -> number; only counts obtained by pure reads are allowed. */
  counters: Record<string, number>;
}

export interface MemorySampleWriteGateOptions {
  /** The change ratio threshold of heapUsedKb relative to the last written value, 5% by default. */
  heapDeltaRatio?: number;
  /**
   * The change ratio threshold of rssKb / externalKb relative to the last written value, 10% by default.
   * On a real machine the host process RSS jumped from 240MB to 1.5GB and externalKb jumped to 1.3GB while heapUsed hardly moved,
   * and a gate looking only at heap judged that minute a heartbeat and silently dropped it; native / external memory must take part in the judgment separately.
   */
  nativeDeltaRatio?: number;
  /** The heartbeat interval when there is no change, 5 minutes by default. */
  heartbeatMs?: number;
}

export interface MemorySampleWriteGate {
  /**
   * Judge whether this sample is written to disk. A non-null return means it should be written, and records that sample as the 'last written value'.
   */
  evaluate(sample: MemorySample, nowMs: number): MemorySampleWriteReason | null;
}

export const MEMORY_SAMPLE_INTERVAL_MS = 60_000;
export const MEMORY_SAMPLE_HEAP_DELTA_RATIO = 0.05;
export const MEMORY_SAMPLE_NATIVE_DELTA_RATIO = 0.1;
export const MEMORY_SAMPLE_HEARTBEAT_MS = 300_000;

const MEMORY_FIELD_ORDER: readonly (keyof MemorySampleFields)[] = [
  "rssKb",
  "heapUsedKb",
  "heapTotalKb",
  "externalKb",
  "arrayBuffersKb",
];

function countersDiffer(a: Record<string, number>, b: Record<string, number>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (a[key] !== b[key]) {
      return true;
    }
  }
  return false;
}

function exceedsRatio(
  current: number | undefined,
  previous: number | undefined,
  ratio: number,
): boolean {
  return (
    current !== undefined &&
    previous !== undefined &&
    Math.abs(current - previous) > Math.max(previous, 1) * ratio
  );
}

export function createMemorySampleWriteGate(
  options: MemorySampleWriteGateOptions = {},
): MemorySampleWriteGate {
  const heapDeltaRatio = options.heapDeltaRatio ?? MEMORY_SAMPLE_HEAP_DELTA_RATIO;
  const nativeDeltaRatio = options.nativeDeltaRatio ?? MEMORY_SAMPLE_NATIVE_DELTA_RATIO;
  const heartbeatMs = options.heartbeatMs ?? MEMORY_SAMPLE_HEARTBEAT_MS;
  let lastWritten: MemorySample | undefined;
  let lastWrittenAt = 0;

  return {
    evaluate(sample, nowMs) {
      let reason: MemorySampleWriteReason | null = null;
      if (!lastWritten) {
        reason = "first";
      } else if (
        exceedsRatio(sample.heapUsedKb, lastWritten.heapUsedKb, heapDeltaRatio) ||
        exceedsRatio(sample.rssKb, lastWritten.rssKb, nativeDeltaRatio) ||
        exceedsRatio(sample.externalKb, lastWritten.externalKb, nativeDeltaRatio)
      ) {
        reason = "changed";
      } else if (countersDiffer(sample.counters, lastWritten.counters)) {
        reason = "changed";
      } else if (nowMs - lastWrittenAt >= heartbeatMs) {
        reason = "heartbeat";
      }
      if (reason) {
        lastWritten = { ...sample, counters: { ...sample.counters } };
        lastWrittenAt = nowMs;
      }
      return reason;
    },
  };
}

export function bytesToKb(bytes: number): number {
  return Math.round(bytes / 1024);
}

/** Convert the result of Node `process.memoryUsage()` into KB fields; omitted when a field is missing. */
export function memoryUsageToSampleFields(usage: {
  rss?: number;
  heapUsed?: number;
  heapTotal?: number;
  external?: number;
  arrayBuffers?: number;
}): MemorySampleFields {
  const fields: MemorySampleFields = {};
  if (typeof usage.rss === "number") fields.rssKb = bytesToKb(usage.rss);
  if (typeof usage.heapUsed === "number") fields.heapUsedKb = bytesToKb(usage.heapUsed);
  if (typeof usage.heapTotal === "number") fields.heapTotalKb = bytesToKb(usage.heapTotal);
  if (typeof usage.external === "number") fields.externalKb = bytesToKb(usage.external);
  if (typeof usage.arrayBuffers === "number") {
    fields.arrayBuffersKb = bytesToKb(usage.arrayBuffers);
  }
  return fields;
}

/**
 * The single-line `key=value` format: fixed memory fields first, counters after in lexicographic order, all rounded to integers.
 * Example: `[memory] role=main reason=first rssKb=1 heapUsedKb=2 app.windows=1`
 */
export function formatMemorySampleLine(
  sample: MemorySample,
  reason: MemorySampleWriteReason,
): string {
  const parts = [`[memory]`, `role=${sample.role}`, `reason=${reason}`];
  for (const field of MEMORY_FIELD_ORDER) {
    const value = sample[field];
    if (typeof value === "number" && Number.isFinite(value)) {
      parts.push(`${field}=${Math.round(value)}`);
    }
  }
  for (const key of Object.keys(sample.counters).sort()) {
    const value = sample.counters[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      parts.push(`${key}=${Math.round(value)}`);
    }
  }
  return parts.join(" ");
}

export type MemoryDiagnosticsProvider = () => Record<string, number>;

export interface MemoryDiagnosticsRegistry {
  /** On a duplicate registration of the same name the latter overrides the former; the returned dispose removes only when it is still its own. */
  register(name: string, provider: MemoryDiagnosticsProvider): { dispose(): void };
  /** Call each provider in turn, with keys prefixed by `<name>.`; when a single provider throws, only it is skipped. */
  collect(): Record<string, number>;
}

export function createMemoryDiagnosticsRegistry(): MemoryDiagnosticsRegistry {
  const providers = new Map<string, MemoryDiagnosticsProvider>();
  return {
    register(name, provider) {
      providers.set(name, provider);
      return {
        dispose() {
          if (providers.get(name) === provider) {
            providers.delete(name);
          }
        },
      };
    },
    collect() {
      const result: Record<string, number> = {};
      for (const [name, provider] of providers) {
        try {
          for (const [key, value] of Object.entries(provider())) {
            if (typeof value === "number" && Number.isFinite(value)) {
              result[`${name}.${key}`] = value;
            }
          }
        } catch {
          // A diagnostic provider does only pure reads; an exception in any provider must not affect other counters or the business.
        }
      }
      return result;
    },
  };
}
