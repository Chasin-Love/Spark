import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseRemoteWorkspaceIdentity } from "@spark/shared";

import * as v4 from "#e2e/helpers/v4-conversation";
import * as ssh from "#e2e/helpers/ssh-remote-p0";
import * as app from "#e2e/helpers/desktop-app";
import * as provider from "#e2e/helpers/custom-openai-provider";
import * as models from "#e2e/helpers/upstream-provider";
import * as network from "#e2e/helpers/conversation-session-network";
import * as recorder from "#e2e/helpers/electron-window-recorder";

const marker = "E2E_R3_SSH_READY";
const providerId = "e2e-r3-ssh-ready";
const providerName = "R3 SSH Ready";
const modelId = "e2e-r3-ssh-ready-model";
const artifactDir = resolve(process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-ssh-ready");
let tunnel: { baseURL: string; close(): Promise<void> } | undefined;

describe(`${marker}: Provider 首连与远端项目对话`, () => {
  after(async () => {
    await tunnel?.close();
    await browser.electron.restoreAllMocks();
    await app.clearAppData();
  });

  it("完整 Personal fixture 经首连同步后，在真实 SSH 项目 中首发并完成", async function () {
    this.timeout(5 * 60_000);
    const config = ssh.readSSHRuntimeConfig(marker);
    await v4.prepareV4ConversationE2E({ skipProvider: true });
    const activeTunnel = await ssh.createSSHReplayTunnel(config, marker);
    tunnel = activeTunnel;
    // Root cause: the seed helper now reads the runtime Base URL, the old environment variable override no longer takes effect; the remote wrongly connected to the local loopback port.
    // Like the other SSH lifecycle cases, explicitly write the remote address of the independent reverse tunnel.
    await provider.seedCustomOpenAIChatCompletionsProvider({
      providerId,
      providerName,
      modelId,
      baseURL: activeTunnel.baseURL,
    });
    await provider.refreshSeededOpenAIProvidersThroughSettings([providerName]);
    await mkdir(artifactDir, { recursive: true });
    // Do not open Process Monitor, so the explicit recording stays bound to the main window.
    const recording =
      process.env.SPARK_E2E_FAILURE_ARTIFACTS === "1"
        ? undefined
        : await recorder.startElectronWindowRecording({
            outputPath: resolve(artifactDir, "main-flow.webm"),
          });
    try {
      const tab = await ssh.connectSSHWorkspace({
        config,
        caseMarker: marker,
        workspacePath: config.workspacePaths[0],
      });
      if (!tab.workspaceIdentity) throw new Error(`${marker}: 远端 workspace identity 丢失`);
      expect(parseRemoteWorkspaceIdentity(tab.workspaceIdentity)?.sourceServerId).toBeTruthy();
      expect(tab.secretPersistedInTab).toBe(false);
      // 0911 fix (new contract after provider-refactor-m2 b10e5e5d80 merged): the remote does not
      // model-selection - the model Provider settings bind to the local Environment, and remote facts are
      // delivered one-way through Provisioning (stated explicitly in the sourceSettingsServiceCollection.ts comment).
      // The remote reconciliation target is now provider_config.json (provider-node's PERSONAL_
      // PROVIDER_CONFIG_FILE, proof that the Provisioning delivery arrived); its content contains provider
      // credential material, so by the redaction principle only existence is asserted, and the content is neither read nor compared.
      const remote = await ssh.runSSHCommand(
        config,
        'test -f "$HOME/.spark/v2/provider_config.json" && echo provisioned',
      );
      expect(remote.stdout).toContain("provisioned");
      // Locally there is likewise only provider_config.json (round 41 evidence: local v2/ matches the remote,
      // the model-selection concept was removed entirely by provider-refactor-m2) - reconcile existence only,
      // and the content contains credential material so by the redaction principle it is not read.
      const localProviderConfig = await readFile(
        resolve(app.getE2EAppDataPaths().appDataDir, "provider_config.json"),
        "utf8",
      ).then(
        () => "present",
        () => "absent",
      );
      expect(localProviderConfig).toBe("present");
      await writeFile(
        resolve(artifactDir, "ready-facts.json"),
        JSON.stringify({ tab, localProviderConfig, remoteProviderConfig: "present" }, null, 2),
      );
      await models.selectUpstreamProviderModelById(modelId, {
        includePlainModelFallback: false,
        providerId,
        providerName,
      });
      await models.selectUpstreamThoughtLevelValue("disabled");
      const requestStart = await network.getUpstreamRequestRecordCount();
      const prompt = `${marker}_PROMPT`;
      const reply = `${marker}_REPLY`;
      await v4.sendV4PromptAndWaitAccepted(
        `${prompt}: 只回复 ${reply}`,
        prompt,
        `${marker}: 首发未被接收`,
      );
      await network.waitForUpstreamRequest(
        { lastUserMessageIncludes: [prompt] },
        `${marker}: 远端请求未到达回放服务`,
        90_000,
        { afterIndex: requestStart - 1 },
      );
      await v4.waitForV4AssistantMessageContaining(reply, 90_000);
      await v4.waitForV4ConversationState(
        (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
        `${marker}: 首发未收口`,
        90_000,
      );
    } finally {
      await browser.saveScreenshot(resolve(artifactDir, "main-final.png"));
      await recording?.stop();
    }
  });
});
