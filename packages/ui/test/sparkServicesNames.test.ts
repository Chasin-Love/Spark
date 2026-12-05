import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// English service-layer error/log strings must say Spark, not ZCode.
describe("services and server names say Spark", () => {
  it("no English ZCode strings remain in the touched service files (source wiring check, weaker)", () => {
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
      "packages/provider-node/src/zcode-builtin-download.ts",
      "packages/services/src/spark-agent/sparkAgentService.ts",
      "packages/services/src/spark-agent/sparkAgentProcessManager.ts",
      "packages/services/src/spark-agent/sparkTaskServiceAdapter.ts",
      "apps/spark-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts",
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
      "packages/services/src/spark-agent/zcodeProtocolClient.ts",
      "packages/ui/src/v4/conversationProjectionStore.ts",
      "packages/server/src/remote/remoteAssetPreflight.ts",
      "apps/spark-cli/packages/node-repl-host/src/runtime-bridge.ts",
      "apps/spark-cli/packages/node-repl-host/src/tool-contract.ts",
      "apps/spark-cli/packages/node-repl-host/test/mcp-server.test.ts",
      "apps/spark-cli/packages/cli/src/plugin-host-command.ts",
      "apps/spark-cli/packages/cli/src/prompt-command.ts",
      "apps/spark-cli/packages/cli/src/tui-prompt-handler-runtime.ts",
      "apps/spark-cli/packages/bootstrap/src/auth-login.ts",
      "packages/services/src/spark-agent/zcodeStdioTransport.ts",
      "packages/ui/src/lib/sparkSessionProjection.ts",
      "packages/ui/src/lib/zcodeUiError.ts",
      "packages/services/src/spark-agent/sparkAgentErrors.ts",
      "packages/shared/src/zcode-agent-policy.ts",
      "packages/shared/src/zcode-agent-runtime.ts",
      "packages/shared/src/feedback.ts",
      "packages/shared/src/zcodeEndpoint.ts",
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
        /"ZCode Computer Use|"ZCode Built-in|"ZCode client config|"ZCode agent process start|to ZCode session id|in ZCode Agent mode|ZCode endpoint requests|ZCode JWT logout|;ZCode;|`ZCode Built-in|ZCode agent process|ZCode agent workspace|ZCode agent stdio transport|ZCode task command|ZCode task facade|ZCode session target|a ZCode session|ZCode session resume config|ZCode snapshot|ZCode stdio tap proxy|ZCode provider runtime headers|ZCode session runtime preferences|ZCode Server|"ZCode app |"ZCode SQLite migration|"ZCode storage adapters|"ZCode MCP adapter|"ZCode runtime constructed|"ZCode runtime configuration resolved|"ZCode plugins resolved|ZCode runtime is not initialized yet|ZCode agent transport closed|ZCode agent runtime was reclaimed|ZCode Agent runtime is not running|ZCode Source Server|ZCode remote resources|ZCode app factory|ZCode CUA broker|ZCode agent's privileges|from a ZCode desktop|updating ZCode config failed|ZCode agent stdio transport is closed|Error\("ZCode agent server command|ZCode agent command resolved|ZCode agent spawn preflight|ZCode agent cancel notification|ZCode agent request timed out|ZCode agent protocol client closed|ZCode agent runtime identity|to the ZCode agent|waiting ZCode agent|Starting the ZCode agent|ZCode agent stays|allowing ZCode agent|initializing the ZCode agent|ZCode agent initialization|ZCode CLI resource sample|ZCode CLI MCP telemetry|ZCode Agent session.|Aligning the ZCode prompt|ZCode compact failed|ZCode session failed|connected ZCode Agent|\[ZCode Agent\]|"ZCode Agent"|ZCode endpoint origin|ZCode file lock|ZCode Checkpoint|ZCode TUI|to ZCode was rejected|no ZCode JWT|ZCode agent warmup/,
      );
    }
  });
  it("bootstrap refresh-cadence test expects the Spark Built-in label (source wiring check, weaker)", () => {
    const src = readFileSync("apps/spark-cli/packages/bootstrap/tests/process-provider-builtin-refresh-cadence.test.ts", "utf-8");
    expect(src).toContain('toThrow("Spark Built-in cdn: HTTP 500")');
    expect(src).not.toContain('toThrow("ZCode Built-in cdn: HTTP 500")');
  });
});
