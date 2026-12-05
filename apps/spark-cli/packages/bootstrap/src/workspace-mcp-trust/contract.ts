import type { McpPort, McpServerConfig } from "@spark/contracts";

import type { WorkspaceMcpTrustReview } from "@spark/shared";
export type { WorkspaceMcpTrustReview } from "@spark/shared";

export interface WorkspaceMcpTrustContract {
  /** Read-only on the current declaration and persisted grants; never connects MCP. */
  inspect(): Promise<Record<string, WorkspaceMcpTrustReview>>;
  /** Re-read the current declaration; refuse on an exact-digest mismatch. Returns after the persist write succeeds, without enabling or connecting. */
  decide(serverName: string, declarationDigest: string, trusted: boolean): Promise<void>;
  /** Re-validated at connection admission; new connections are refused after config removal, change, corruption or revocation. */
  allows(serverName: string, config: McpServerConfig): Promise<boolean>;
  /** The same target reuses this gate; an invalidated signal only blocks later operations, never closing the shared raw port. */
  guard(port: McpPort, signal?: AbortSignal): McpPort;
}
