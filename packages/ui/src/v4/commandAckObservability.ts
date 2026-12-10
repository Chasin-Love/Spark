/**
 * v4 command ack observability: in production builds renderer logging is turned off entirely (see ui/logger.ts),
 * and e2e / on-site troubleshooting needs a probe-able closing point. Here each command's ack summary is written into a
 * bounded ring buffer on window (a debug surface on the same footing as __forgeSessionStoreE2E), without heavy payloads such as message bodies.
 */
export interface V4CommandAckSummary {
  type: string;
  status: string;
  reasonCode?: string;
  revisionAtDecision?: number;
  at: number;
}

const MAX_ACK_ENTRIES = 50;

type V4AckDebugWindow = Window & {
  __forgeV4CommandAcksE2E?: V4CommandAckSummary[];
};

export function recordV4CommandAck(summary: V4CommandAckSummary): void {
  if (typeof window === "undefined") return;
  const host = window as V4AckDebugWindow;
  const buffer = (host.__forgeV4CommandAcksE2E ??= []);
  buffer.push(summary);
  if (buffer.length > MAX_ACK_ENTRIES) {
    buffer.splice(0, buffer.length - MAX_ACK_ENTRIES);
  }
}
