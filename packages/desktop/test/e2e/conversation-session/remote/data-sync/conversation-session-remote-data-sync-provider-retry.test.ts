import {
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import { ServiceChannels } from "@spark/shared";
import type { ProviderSettingsView } from "@spark/provider";
import {
  callHandoffHost,
  installHandoffRpcProbe,
  restoreHandoffProbes,
} from "#e2e/helpers/remote-project-handoff-probe";
import { clearAppData, clickTestIdByDom, waitForTestIdByDom } from "#e2e/helpers/desktop-app";
import { createAndConfigurePersonalProvider } from "#e2e/helpers/personal-provider-settings";
import {
  chmodRemoteContainerPath,
  readRemoteContainerFile,
  readRemoteDockerContainer,
} from "#e2e/helpers/remote-docker-target";
import {
  connectSSHWorkspace,
  prepareSSHConnectionPage,
  readSSHRuntimeConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// DSYNC-13: the read-only "Model providers" category on the data sync page and failure retry (docs/remote/data-sync.md "Model providers (read-only)").
// Event order: open a project on the device (lane registers, first delivery succeeds) -> set ~/.spark/v2 in the container to read-only
// -> save the model config once locally (personal-config delivery fails, the lane records the failure) -> the category shows the failure and "Retry"
// -> restore writable -> click "Retry" (the same lane, trigger user-retry) -> the state becomes success, and the config in the container is updated.
const CASE_MARKER = "E2E_DSYNC_13_PROVIDER_RETRY";
const PROVIDER_NAME = "E2E DSYNC 13 Provider";
const PROVIDER_BASE_URL = "https://dsync13.example.com/v1";
const PROVIDER_API_KEY = "sk-e2e-dsync13-0123456789abcd";
const REMOTE_PROVIDER_DIR = "/home/dev/.spark/v2";
const REMOTE_PROVIDER_CONFIG = `${REMOTE_PROVIDER_DIR}/provider_config.json`;
const SYNC_TIMEOUT_MS = 120_000;

async function readProvisioningState(): Promise<{ state: string | null; text: string } | null> {
  return await browser.execute(() => {
    const status = document.querySelector<HTMLElement>(
      '[data-testid="remote-sync-providers-status"]',
    );
    return status
      ? { state: status.dataset.provisioningState ?? null, text: status.textContent ?? "" }
      : null;
  });
}

async function waitForProvisioningState(state: string, timeoutMsg: string) {
  await browser.waitUntil(async () => (await readProvisioningState())?.state === state, {
    timeout: SYNC_TIMEOUT_MS,
    timeoutMsg: `${CASE_MARKER}: ${timeoutMsg}（当前 ${JSON.stringify(await readProvisioningState())}）`,
  });
  return (await readProvisioningState())!;
}

async function readRemoteProviderConfig(container: string): Promise<string> {
  try {
    return await readRemoteContainerFile(container, REMOTE_PROVIDER_CONFIG);
  } catch {
    return "";
  }
}

describe(`${CASE_MARKER}: 数据同步页模型提供商失败重试`, () => {
  after(async () => {
    await restoreHandoffProbes();
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DSYNC-13-01 远端写入失败后分类显示失败原因与重试，恢复可写后重试成功并更新远端配置", async function () {
    this.timeout(20 * 60_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    const container = readRemoteDockerContainer(CASE_MARKER);
    const workspacePath = config.workspacePaths[0];

    await prepareSSHConnectionPage(CASE_MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });
    // Open a project on the device: the lane registers here, the first delivery is the connection publish barrier, and only after it succeeds does it enter the project.
    await connectSSHWorkspace({ caseMarker: CASE_MARKER, config, workspacePath });
    await installHandoffRpcProbe();
    expect(await readRemoteProviderConfig(container)).not.toContain(PROVIDER_NAME);

    // Run as dev for it to take effect on the remote server (root ignores permission bits); it must be restored before the case ends.
    await chmodRemoteContainerPath(container, "a-w", REMOTE_PROVIDER_DIR);
    let restored = false;
    try {
      await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 30_000 });
      await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 30_000 });
      await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "modelProvider"), {
        timeout: 30_000,
        timeoutMsg: `${CASE_MARKER}: 设置页没有模型供应商分区`,
      });
      await createAndConfigurePersonalProvider({
        apiKey: PROVIDER_API_KEY,
        baseURL: PROVIDER_BASE_URL,
        providerName: PROVIDER_NAME,
      });
      // The on-disk write precedes the registry refresh after the save command; waiting for the file only would let the category page read the old snapshot with no Key.
      // Use the read-only service snapshot from the same source as the UI as the fixture readiness condition, without forcing a refresh or modifying product state.
      await browser.waitUntil(
        async () => {
          const view = await callHandoffHost<ProviderSettingsView>(
            ServiceChannels.ProviderSettings,
            "getView",
          );
          const access = view.providers.find((provider) => provider.providerName === PROVIDER_NAME)
            ?.effectiveConfig.access;
          return Boolean(access && "apiKey" in access && access.apiKey === PROVIDER_API_KEY);
        },
        { timeout: 15_000, timeoutMsg: "新供应商尚未发布包含 API Key 的有效配置" },
      );

      await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "dataSync"), {
        timeout: 30_000,
        timeoutMsg: `${CASE_MARKER}: 设置页没有数据同步分区`,
      });
      await waitForTestIdByDom("remote-sync-device-list", {
        timeout: 60_000,
        timeoutMsg: `${CASE_MARKER}: 数据同步页没有在线设备`,
      });
      await clickTestIdByDom("remote-sync-device-action");
      await waitForTestIdByDom("remote-sync-dialog", { timeout: 30_000 });

      // The overview row cannot be checked; when the latest attempt failed it shows "Sync failed".
      await waitForTestIdByDom("remote-sync-overview-providers", { timeout: 30_000 });
      expect(
        await $('[data-testid="remote-sync-overview-checkbox-providers"]').getAttribute("disabled"),
      ).not.toBeNull();
      await clickTestIdByDom("remote-sync-tab-providers");
      const failed = await waitForProvisioningState("failed", "保存模型配置后没有显示下发失败");
      expect(failed.text).toContain("自动同步失败");
      await waitForTestIdByDom("remote-sync-providers-retry", { timeout: 10_000 });

      // The list is read-only, and the API Key shows only a mask.
      const listText = await browser.execute(
        () =>
          document.querySelector('[data-testid="remote-sync-resource-list"]')?.textContent ?? "",
      );
      expect(listText).toContain(PROVIDER_NAME);
      expect(listText).toContain(PROVIDER_BASE_URL);
      expect(listText).toContain("abcd");
      expect(listText).not.toContain(PROVIDER_API_KEY);
      const overview = await browser.execute(
        () => document.querySelector('[data-testid="remote-sync-dialog"]')?.textContent ?? "",
      );
      expect(overview).not.toContain(PROVIDER_API_KEY);

      await chmodRemoteContainerPath(container, "u+w", REMOTE_PROVIDER_DIR);
      restored = true;
      await clickTestIdByDom("remote-sync-providers-retry");
      const success = await waitForProvisioningState("success", "重试后状态没有变为成功");
      expect(success.text).toContain("已自动同步");
      expect(await $('[data-testid="remote-sync-providers-retry"]').isExisting()).toBe(false);

      const remoteConfig = await readRemoteProviderConfig(container);
      expect(remoteConfig).toContain(PROVIDER_NAME);
      expect(remoteConfig).toContain(PROVIDER_BASE_URL);
    } finally {
      if (!restored) await chmodRemoteContainerPath(container, "u+w", REMOTE_PROVIDER_DIR);
    }
  });
});
