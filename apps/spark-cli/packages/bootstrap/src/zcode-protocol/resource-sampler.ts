import type { Logger } from "@spark/contracts";
import { startCliMemoryDiagnostics } from "@spark/adapters/memory-diagnostics";
import {
  createMemorySampleWriteGate,
  memoryUsageToSampleFields,
  zcodeProtocolNotifications,
  type MemorySample,
  type ZCodeProtocolNotification,
} from "@spark/shared";
import {
  createSparkProcessResourceSampler,
  type SparkProcessResourceSampler,
} from "../process-resource-sampler.js";
import type { ZCodeProtocolAgentServer } from "./server.js";

export function startProtocolResourceSampler(
  server: ZCodeProtocolAgentServer,
  send: (message: ZCodeProtocolNotification) => void,
  logger: Logger,
): SparkProcessResourceSampler | undefined {
  try {
    // Local memory diagnostic log: reuses the same 60s beat,
    // writing one line only after change/heartbeat gating, avoiding disk writes at message-stream frequency.
    const memoryDiagnosticsGate = createMemorySampleWriteGate();
    const sampler = createSparkProcessResourceSampler({
      onSample: (sample, memoryUsage) => {
        send({
          method: zcodeProtocolNotifications.processResourceSample,
          params: sample,
        });
        // Resident-session TTL / watermark convergence borrows the resource-sampling beat (60s) as a backstop, adding no timer;
        // the sampler already backstops onSample exceptions, so a single rebalance failure does not affect telemetry reporting.
        server.rebalanceResidentSessions();
        try {
          // On the same beat, transient-event time backstop eviction runs before sampling, so eventRows in the log reflects the post-eviction residency.
          server.pruneSessionEventStores();
          server.pruneDetachedChildPublishers();
        } catch {
          // A backstop-eviction failure affects neither resource reporting nor the diagnostic log.
        }
        try {
          const memorySample: MemorySample = {
            role: "agent_node",
            ...memoryUsageToSampleFields(memoryUsage),
            counters: server.collectMemoryDiagnostics(),
          };
          const reason = memoryDiagnosticsGate.evaluate(memorySample, Date.now());
          if (reason) {
            const { role: _role, counters, ...memoryFields } = memorySample;
            logger.info("Process memory sample", {
              event: "zcode_protocol.process.memory_sample",
              reason,
              ...memoryFields,
              counters,
            });
          }
        } catch {
          // A diagnostic-log failure drops only the current sample, affecting neither resource reporting nor rebalance.
        }
      },
    });
    sampler.start();
    let diagnostics: { stop(): void } | undefined;
    try {
      diagnostics = startCliMemoryDiagnostics(() =>
        server.collectMemoryDiagnostics({ includeEventStats: false }),
      );
    } catch {
      // An unavailable inspector must not affect the protocol handshake or the existing resource sampling.
    }
    return {
      start: () => sampler.start(),
      stop: () => {
        diagnostics?.stop();
        sampler.stop();
      },
    };
  } catch {
    // Resource telemetry is best effort; an initialization failure must not change the Agent startup result.
    return undefined;
  }
}
