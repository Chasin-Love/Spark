/**
 * The standard cli-official-command-endpoint call: the agent entry creates one endpoint, and each session execution port is wrapped with it.
 */
import type { ExecutionPort } from "@spark/contracts";
import type {
  CliOfficialCommandEndpointContract,
  OfficialCommandEndpointOptions,
  OfficialCommandWorkspace,
} from "./contract.js";

export function exampleCliOfficialCommandEndpoint(
  contract: CliOfficialCommandEndpointContract,
  options: OfficialCommandEndpointOptions,
  sessionId: string,
  workspace: OfficialCommandWorkspace,
  basePort: ExecutionPort,
): { port: ExecutionPort; close: () => Promise<void> } {
  const endpoint = contract.createOfficialCommandEndpoint(options);
  const port = contract.withOfficialCommandEnv(basePort, () =>
    endpoint.envForSession(sessionId, workspace),
  );
  // Closed at agent exit: tokens invalidated, socket directory deleted.
  return { port, close: () => endpoint.close() };
}
