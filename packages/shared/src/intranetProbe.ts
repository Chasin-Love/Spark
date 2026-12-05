export interface IntranetProbeTcpTarget {
  /** The unique ID of the target; defaults to host:port when not passed */
  id?: string;
  kind?: "tcp";
  host: string;
  /** Default 22 (SSH) */
  port?: number;
  /** Timeout of a single probe, default 800ms */
  timeoutMs?: number;
}

export interface IntranetProbeServiceTarget {
  /** The unique ID of the target; defaults to url when not passed */
  id?: string;
  kind: "service";
  /** The intranet probe service URL, for example provided by the caller through .env */
  url: string;
  /** The marker expected to be returned by the service (optional) */
  expectedMarker?: string;
  /** A simple token (optional); placed in the x-zcode-intranet-token request header */
  token?: string;
  /** Timeout of a single probe, default 800ms */
  timeoutMs?: number;
}

export type IntranetProbeTarget = IntranetProbeTcpTarget | IntranetProbeServiceTarget;

export interface IntranetProbeRequest {
  targets: IntranetProbeTarget[];
  /** The maximum number of retries per target, default 2, range [1, 3] */
  attempts?: number;
  /**
   * How many targets must hit to count as 'on the intranet'.
   * Default 1 (any one reachable target is enough).
   */
  requiredSuccessCount?: number;
}

export interface IntranetProbeTcpTargetResult {
  targetId: string;
  kind: "tcp";
  host: string;
  port: number;
  reachable: boolean;
  /** The actual number of attempts */
  attemptCount: number;
  /** Elapsed milliseconds when reachable, null when unreachable */
  latencyMs: number | null;
  /** The reason of the last failure */
  error?: string;
}

export interface IntranetProbeServiceTargetResult {
  targetId: string;
  kind: "service";
  url: string;
  reachable: boolean;
  /** The actual number of attempts */
  attemptCount: number;
  /** Elapsed milliseconds when reachable, null when unreachable */
  latencyMs: number | null;
  /** The marker returned by the service (if any) */
  marker?: string;
  /** The reason of the last failure */
  error?: string;
}

export type IntranetProbeTargetResult =
  | IntranetProbeTcpTargetResult
  | IntranetProbeServiceTargetResult;

export interface IntranetProbeResult {
  /** The final intranet judgment */
  isIntranet: boolean;
  /** The number of targets probed successfully */
  reachedTargetCount: number;
  /** The judgment threshold */
  requiredSuccessCount: number;
  /** The total number of targets taking part in the probe */
  totalTargets: number;
  /** Timestamp (ms) */
  checkedAt: number;
  /** The current probe strategy */
  strategy: "tcp-connect" | "service-http" | "mixed";
  results: IntranetProbeTargetResult[];
}

export interface IntranetProbeServiceResponse {
  ok: boolean;
  marker?: string;
}
