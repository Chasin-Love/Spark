import type { SessionId, SessionStorePort, TraceContext } from "@spark/contracts";
import type { CliScope, CliSessionControl } from "@spark/session-control/contracts";
import type { SparkApp } from "../app/types.js";

/** The minimal start params of a new root; actor mode, permission, parentSessionId and subagent config are not accepted. */
export interface CliRootAppRequest {
  sessionId: SessionId;
  cwd: string;
  model?: string;
  /** Only for a brand-new session this manager just created through a stable fork. */
  resume: boolean;
  traceContext?: TraceContext;
}

export interface CliSessionControlRuntimeOptions {
  /** Trusted standalone-CLI start scope; the current adapter owns no cross-process owner routing. */
  workspace: CliScope;
  sessionStore: SessionStorePort;
  /** Past the limit, new requests are refused without evicting idempotent-receipt replays; default 4096 requests / 128 roots. */
  limits?: { requests?: number; roots?: number };
  /** Create a root app with the standalone CLI config. Actor options must not be expanded nor its yolo/approvals inherited. */
  createRootApp(input: CliRootAppRequest): Promise<SparkApp>;
}

export interface CliSessionControlRuntime {
  readonly control: CliSessionControl;
  /** Provenance comes from trusted start options; borrowed decides only close duty, never target read/write permission. */
  attachRoot(app: SparkApp, provenance: "new-independent-root" | "unverified-history"): void;
  /** Seal admission first, then interrupt, wait for persistence and close the roots this manager created; a borrowed root is closed by the caller. */
  close(): Promise<void>;
}
