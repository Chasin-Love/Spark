import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// English service-layer error/log strings must say Spark, not Forge.
describe("services and server names say Spark", () => {
  it("no English Forge strings remain in the touched service files (source wiring check, weaker)", () => {
    const files = [
      "packages/services/src/session/taskIndexRepo.ts",
      "packages/services/src/node.ts",
      "packages/services/src/plugins/pluginsService.ts",
      "packages/services/src/cua-permission-broker/cuaAgentAdmissionGate.ts",
      "packages/services/src/coding-plan-subscription/bigmodelCodingPlanSubscriptionProvider.ts",
      "packages/services/src/spark-agent/sparkAgentProcessManager.ts",
      "packages/services/src/conversation-share/conversationShareService.ts",
      "packages/server/src/stdioDeviceMid.ts",
      "packages/server/src/bundledSparkBuiltinProviderConfig.ts",
      "packages/provider-node/src/forge-builtin-download.ts",
      "packages/services/src/spark-agent/sparkAgentService.ts",
      "packages/services/src/spark-agent/sparkAgentProcessManager.ts",
      "packages/services/src/spark-agent/sparkTaskServiceAdapter.ts",
      "apps/spark-cli/packages/bootstrap/src/forge-protocol/server-operations.ts",
      "packages/spark-server-cli/src/runtime/updateHandoff.ts",
      "packages/spark-server-cli/src/runtime/lock.ts",
      "packages/spark-server-cli/src/runtime/stableLauncher.ts",
      "packages/spark-server-cli/src/runtime/updatePreparation.ts",
      "packages/spark-server-cli/src/runtime/startupRecovery.ts",
      "packages/spark-server-cli/src/runtime/updateCommand.ts",
      "packages/spark-server-cli/src/runtime/installationOwnership.ts",
      "packages/spark-server-cli/src/runtime/manifest.ts",
      "packages/spark-server-cli/src/server-core/proxyStdio.ts",
      "packages/spark-server-cli/src/platform/serviceManager.ts",
      "packages/spark-server-cli/src/cli.ts",
      "packages/desktop/test/e2e/reporting/e2e-node-coverage.ts",
      "apps/spark-cli/packages/bootstrap/src/app/startup-marks.ts",
      "apps/spark-cli/packages/bootstrap/src/app/create-app.ts",
      "apps/spark-cli/packages/bootstrap/src/app/session-store.ts",
      "packages/services/src/spark-agent/forgeProtocolClient.ts",
      "packages/ui/src/v4/conversationProjectionStore.ts",
      "packages/server/src/remote/remoteAssetPreflight.ts",
      "apps/spark-cli/packages/node-repl-host/src/runtime-bridge.ts",
      "apps/spark-cli/packages/node-repl-host/src/tool-contract.ts",
      "apps/spark-cli/packages/node-repl-host/test/mcp-server.test.ts",
      "apps/spark-cli/packages/cli/src/plugin-host-command.ts",
      "apps/spark-cli/packages/cli/src/prompt-command.ts",
      "apps/spark-cli/packages/cli/src/tui-prompt-handler-runtime.ts",
      "apps/spark-cli/packages/bootstrap/src/auth-login.ts",
      "packages/services/src/spark-agent/forgeStdioTransport.ts",
      "packages/ui/src/lib/sparkSessionProjection.ts",
      "packages/ui/src/lib/forgeUiError.ts",
      "packages/services/src/spark-agent/sparkAgentErrors.ts",
      "packages/shared/src/forge-agent-policy.ts",
      "packages/shared/src/forge-agent-runtime.ts",
      "packages/shared/src/feedback.ts",
      "packages/shared/src/forgeEndpoint.ts",
      "packages/shared/src/node/atomicFileLock.ts",
      "packages/ui/src/settings/mcpSettingsShared.ts",
      "packages/desktop/src/host/index.ts",
      "packages/server/src/source-server/sourceServerProbe.ts",
      "packages/services/src/git/repo/gitCheckpointHelpers.ts",
      "packages/spark-server-cli/src/cli.ts",
      "packages/ui/src/project-workflow/WorkflowRunPaneSaveSlots.tsx",
      "packages/services/src/oauth/providers/zaiProviderAdapter.ts",
    ];
    for (const f of files) {
      const src = readFileSync(f, "utf-8");
      expect(src, f).not.toMatch(
        /"Forge Computer Use|"Forge Built-in|"Forge client config|"Forge agent process start|to Forge session id|in Forge Agent mode|Forge endpoint requests|Forge JWT logout|;Forge;|`Forge Built-in|Forge agent process|Forge agent workspace|Forge agent stdio transport|Forge task command|Forge task facade|Forge session target|a Forge session|Forge session resume config|Forge snapshot|Forge stdio tap proxy|Forge provider runtime headers|Forge session runtime preferences|Forge Server|"Forge app |"Forge SQLite migration|"Forge storage adapters|"Forge MCP adapter|"Forge runtime constructed|"Forge runtime configuration resolved|"Forge plugins resolved|Forge runtime is not initialized yet|Forge agent transport closed|Forge agent runtime was reclaimed|Forge Agent runtime is not running|Forge Source Server|Forge remote resources|Forge app factory|Forge CUA broker|Forge agent's privileges|from a Forge desktop|updating Forge config failed|Forge agent stdio transport is closed|Error\("Forge agent server command|Forge agent command resolved|Forge agent spawn preflight|Forge agent cancel notification|Forge agent request timed out|Forge agent protocol client closed|Forge agent runtime identity|to the Forge agent|waiting Forge agent|Starting the Forge agent|Forge agent stays|allowing Forge agent|initializing the Forge agent|Forge agent initialization|Forge CLI resource sample|Forge CLI MCP telemetry|Forge Agent session.|Aligning the Forge prompt|Forge compact failed|Forge session failed|connected Forge Agent|\[Forge Agent\]|"Forge Agent"|Forge endpoint origin|Forge file lock|Forge Checkpoint|Forge TUI|to Forge was rejected|no Forge JWT|Forge agent warmup/,
      );
    }
  });
  it("bootstrap refresh-cadence test expects the Spark Built-in label (source wiring check, weaker)", () => {
    const src = readFileSync("apps/spark-cli/packages/bootstrap/tests/process-provider-builtin-refresh-cadence.test.ts", "utf-8");
    expect(src).toContain('toThrow("Spark Built-in cdn: HTTP 500")');
    expect(src).not.toContain('toThrow("Forge Built-in cdn: HTTP 500")');
  });
});
