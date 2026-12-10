import type { AppSessionControl, AppSessionTrustedContext } from "@spark/session-control/contracts";
import type { ForgeProtocolAgentServerContext } from "../forge-protocol/server-types.js";

export interface AppSessionControlBindingOptions {
  requestClient: ForgeProtocolAgentServerContext["requestClient"];
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  sourceServerId?: string;
}
export interface AppSessionControlBinding {
  kind: "app";
  control: AppSessionControl;
  /** Model tools are session-type callers: the context always carries the root session. */
  context(): AppSessionTrustedContext;
}
