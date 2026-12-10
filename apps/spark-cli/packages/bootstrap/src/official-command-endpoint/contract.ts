/**
 * The cli-official-command-endpoint outward contract (Spark Sites tech plan 5.8).
 * An official plugin command (such as forge-site) holds no credentials and calls forge-server through the agent local endpoint;
 * the endpoint recognizes the session by session token, lets only OFFICIAL_COMMAND_ROUTES through, and fetches identity headers fresh from the host per request.
 */
import type { ExecutionPort, Logger, OfficialMcpAuthHeadersResult } from "@spark/contracts";

/** The allowed path prefixes and the official plugin each belongs to. Only the interfaces listed here may borrow the user identity. */
export const OFFICIAL_COMMAND_ROUTES: readonly { prefix: string; pluginId: string }[] = [
  { prefix: "/api/v1/sites", pluginId: "forge-site" },
];

/** The endpoint own error kinds (invalid / auth / network), told to the CLI via a response header so the CLI tells network errors from server errors. */
export const OFFICIAL_ENDPOINT_ERROR_HEADER = "X-Forge-Official-Endpoint-Error";

/** The workspace of the session that fired the command; the same pair of values as that session MCP connections. */
export interface OfficialCommandWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
}

/** Facts the endpoint observed for a session. */
export interface OfficialCommandSessionObserver {
  /** Called on receiving `POST /api/v1/sites/{siteId}/deployments`, before identity fetch and forwarding, result ignored. */
  onSiteDeploymentRequested(): void;
}

export interface OfficialCommandEndpointOptions {
  /** Fetch identity headers from the host via interaction/requestOfficialMcpAuthHeaders (consumer=plugin-command). */
  resolveHeaders(input: {
    pluginId: string;
    targetOrigin: string;
    workspace: OfficialCommandWorkspace;
    signal: AbortSignal;
  }): Promise<OfficialMcpAuthHeadersResult>;
  /** The same expression as the official MCP trusted origin, following production / test and self-hosted environments. */
  resolveSparkApiOrigin(): string;
  appVersion?: string;
  /** Environment used for the vendor master switch (default process.env). */
  env?: NodeJS.ProcessEnv;
  /** Goes through the agent network config (proxy, CA); on a direct connection the request body is forwarded as a stream. */
  fetch: typeof globalThis.fetch;
  logger?: Pick<Logger, "debug" | "info" | "warn">;
  platform?: NodeJS.Platform;
}

export interface OfficialCommandEndpoint {
  /**
   * The env this session Bash/tool subprocesses carry; listening starts only on first call, and the same session gets the same token.
   * workspace and observer are recorded on the session and carried to the host when fetching identity headers. After close, an empty object is returned.
   */
  envForSession(
    sessionId: string,
    workspace: OfficialCommandWorkspace,
    observer?: OfficialCommandSessionObserver,
  ): Promise<Record<string, string>>;
  /** Invalidate all tokens, disconnect and delete the socket directory; safe to call repeatedly. */
  close(): Promise<void>;
}

export interface CliOfficialCommandEndpointContract {
  /** Create the endpoint without listening immediately. One per agent process, shared across sessions. */
  createOfficialCommandEndpoint(options: OfficialCommandEndpointOptions): OfficialCommandEndpoint;
  /**
   * Wrap the session execution port: the env overlay of foreground and background commands gains the endpoint address and token.
   * All underlying execution capabilities are kept, including the Bash background lifecycle and background waiting beyond the ExecutionPort interface,
   * with their modes, execution options, results and errors; a capability the underlying port lacks is not exposed.
   * Requests with `base: "empty"` get no injection; when resolveEnv fails, execution proceeds as usual (the CLI reports not-logged-in).
   */
  withOfficialCommandEnv(
    port: ExecutionPort,
    resolveEnv: () => Promise<Record<string, string>>,
    logger?: Pick<Logger, "warn">,
  ): ExecutionPort;
}
