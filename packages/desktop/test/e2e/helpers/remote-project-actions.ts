import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import { clickTestIdByDom, readSettings, waitForTestIdByDom } from "./desktop-app.js";
import {
  readRemoteTabSnapshot,
  waitForRemoteTab,
  waitForSSHDirectoryStep,
} from "./ssh-remote-p0.js";
import { selectTaskOrganizeMode } from "./workspace-agent-warmup.js";

/** Once projects are flattened, device disconnect belongs to the settings page; find the route by the authoritative Source instead of borrowing the first device action. */
export async function disconnectRemoteSource(
  sourceId: string,
  caseMarker: string,
  options: { workspaceIdentities?: readonly string[] } = {},
): Promise<void> {
  await clickRemoteSourceAction(sourceId, caseMarker, "disconnect");
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 15_000 });
  await selectTaskOrganizeMode(["项目", "Project"]);
  const identities = options.workspaceIdentities;
  if (identities?.length) {
    // Root cause: the old case waited for the settings history projection to become failed, so with the new project already offline it still waited 30 seconds in vain.
    // Current connection display belongs to Source/project directory; wait for the actual project row with the given identity instead of reading the retired projection to judge readiness.
    let latest: Array<{ identity: string; status: string | null }> = [];
    try {
      await browser.waitUntil(
        async () => {
          latest = await browser.execute(
            (identities) =>
              identities.map((identity) => ({
                identity,
                status:
                  document.querySelector<HTMLElement>(
                    `[data-project-workspace-identity=${JSON.stringify(identity)}]`,
                  )?.dataset.connectionState ?? null,
              })),
            identities,
          );
          return latest.every((project) => project.status === "offline");
        },
        { timeout: 30_000, timeoutMsg: `${caseMarker}: 目标项目未离线` },
      );
    } catch (cause) {
      throw new Error(`${caseMarker}: 目标项目未离线；latest=${JSON.stringify(latest)}`, { cause });
    }
  }
}

export async function connectRemoteSourceFromSettings(
  sourceId: string,
  caseMarker: string,
): Promise<void> {
  await clickRemoteSourceAction(sourceId, caseMarker, "connect");
}

/** Open the remote devices section of the settings page; when the settings page is already open, only switch sections, without clicking the global entry that is covered by settings. */
export async function openRemoteDevicesSettings(): Promise<void> {
  if (!(await $(`[data-testid="${TID_SETTINGS_PAGE}"]`).isDisplayed())) {
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 15_000 });
    await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 15_000 });
  }
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "remoteDevices"), { timeout: 15_000 });
}

/** Wait for the given device card in the settings page to show the target connection status label (`data-remote-connection-status`). */
export async function waitForDeviceStatus(
  sourceId: string,
  status: string,
  caseMarker: string,
  timeout = 60_000,
): Promise<void> {
  await $(
    `[data-source-server-card="${sourceId}"] [data-remote-connection-status="${status}"]`,
  ).waitForDisplayed({ timeout, timeoutMsg: `${caseMarker}: 设备卡未进入 ${status}` });
}

function remoteDeviceCardSelector(sourceId: string): string {
  return `[data-source-server-card=${JSON.stringify(sourceId)}]`;
}

/** RDUX-13: devices collapse into one row by default, with connection, projects, logs and banners in the expanded area; when already expanded, do not toggle again. */
export async function expandRemoteDeviceRow(sourceId: string, caseMarker: string): Promise<void> {
  const card = remoteDeviceCardSelector(sourceId);
  const toggle = $(`${card} [data-source-server-toggle]`);
  await toggle.waitForDisplayed({
    timeout: 30_000,
    timeoutMsg: `${caseMarker}: 找不到设备行 ${sourceId}`,
  });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await $(`${card} [data-device-details]`).waitForDisplayed({
    timeout: 10_000,
    timeoutMsg: `${caseMarker}: 设备行 ${sourceId} 没有展开`,
  });
}

/**
 * RDUX-13: editing and disconnecting a connected device live in the device row's 「更多」 ("More") menu. The menu renders in a Portal, and its owner is decided by the
 * device row containing the trigger button; menu item text may carry a description (the disconnect item always shows a note that tasks keep running), so match by prefix.
 */
export async function selectRemoteDeviceMenuItem(
  sourceId: string,
  labels: readonly string[],
  caseMarker: string,
): Promise<void> {
  const trigger = `${remoteDeviceCardSelector(sourceId)} [data-device-row-actions] button[aria-haspopup="menu"]`;
  await browser.waitUntil(
    async () => {
      await $(trigger).click();
      const selected = await browser.execute((allowedLabels) => {
        const item = Array.from(
          document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]'),
        ).find(
          (candidate) =>
            !candidate.hasAttribute("data-disabled") &&
            allowedLabels.some((label) => candidate.textContent?.trim().startsWith(label)),
        );
        item?.click();
        return Boolean(item);
      }, labels);
      if (!selected) await browser.keys("Escape");
      return selected;
    },
    {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: `${caseMarker}: 设备 ${sourceId} 的更多菜单没有可用的 ${labels.join("/")}`,
    },
  );
}

/**
 * RDUX-13: when a background connection stops and waits for the user (waiting for input, completed, failed or cancelled), its device's collapsed row shows "需要处理" ("needs attention"),
 * and the progress block sits in the expanded area. Only expand rows with that badge: when the badge is missing the progress block stays hidden, and the caller's wait fails and exposes the regression.
 */
export async function expandRemoteDeviceRowsNeedingAttention(): Promise<number> {
  return browser.execute(() => {
    let expanded = 0;
    for (const row of document.querySelectorAll<HTMLElement>("[data-source-server-row]")) {
      const toggle = row.querySelector<HTMLElement>(
        '[data-source-server-toggle][aria-expanded="false"]',
      );
      if (!toggle || !row.querySelector('[data-remote-connection-status="pending"]')) continue;
      toggle.click();
      expanded += 1;
    }
    return expanded;
  });
}

/** RDUX-13 locating: only expand the target device row, with focus on its device-name button and a persistent highlight. */
export async function waitForRemoteDeviceLocated(
  sourceId: string,
  caseMarker: string,
  timeout = 15_000,
): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute((card) => {
        const section = document.querySelector(card);
        const toggle = section?.querySelector("[data-source-server-toggle]");
        return (
          Boolean(toggle) &&
          document.activeElement === toggle &&
          toggle?.getAttribute("aria-expanded") === "true" &&
          section?.hasAttribute("data-highlighted") === true
        );
      }, remoteDeviceCardSelector(sourceId)),
    { timeout, timeoutMsg: `${caseMarker}: 设置页没有定位到设备 ${sourceId}` },
  );
}

async function clickRemoteSourceAction(
  sourceId: string,
  caseMarker: string,
  action: "connect" | "disconnect",
): Promise<void> {
  const settings = await readSettings();
  const source = settings.sourceServers?.find((item) => item.sourceServerId === sourceId);
  if (!source) throw new Error(`${caseMarker}: 找不到 Source ${sourceId}`);
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 15_000 });
  await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 15_000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "remoteDevices"), { timeout: 15_000 });
  if (action === "disconnect") {
    await selectRemoteDeviceMenuItem(sourceId, ["断开", "Disconnect"], caseMarker);
    return;
  }
  // Locate the device row by the authoritative sourceServerId; connect is the in-row primary action when attention is needed.
  await browser.waitUntil(
    () =>
      browser.execute((card) => {
        const button = Array.from(
          document.querySelectorAll<HTMLButtonElement>(`${card} [data-device-row-actions] button`),
        ).find(
          (item) =>
            item.getClientRects().length &&
            !item.disabled &&
            ["连接", "Connect"].includes(item.innerText.trim()),
        );
        button?.click();
        return Boolean(button);
      }, remoteDeviceCardSelector(sourceId)),
    {
      timeout: 30_000,
      interval: 200,
      timeoutMsg: `${caseMarker}: 目标设备没有可用的连接入口`,
    },
  );
}

/** Clicking an existing project keeps the original directory intent; it neither re-enters the route nor creates a remote no-project chat. */
export async function reconnectRemoteProject(identity: string, caseMarker: string): Promise<void> {
  const before = await readRemoteTabSnapshot(identity);
  if (!before.workspacePath) throw new Error(`${caseMarker}: 找不到保留项目路径`);
  await requestRemoteProjectConnection(identity, caseMarker);
  await waitForSSHDirectoryStep(caseMarker);
  await waitForRemoteTab({
    caseMarker,
    expectedIdentity: identity,
    expectedPath: before.workspacePath,
  });
}

/** Fault/upgrade cases need to observe intermediate connection states; the caller decides when to release the barrier. */
export async function requestRemoteProjectConnection(
  identity: string,
  caseMarker: string,
  options: { retryFailure?: boolean } = {},
): Promise<void> {
  await selectTaskOrganizeMode(["项目", "Project"]);
  const row = $(`[data-project-workspace-identity=${JSON.stringify(identity)}]`);
  await row.waitForDisplayed({ timeout: 30_000, timeoutMsg: `${caseMarker}: 项目入口未保留` });
  await row.moveTo();
  await row.$('[data-testid="virtual-project-menu"]').click();
  await $('[data-testid="virtual-project-connect"]').click();
  if (!options.retryFailure) return;
  // A failed project first shows the original fault, then the user clicks retry in the original wizard; just opening the page does not count as a recovery action.
  await browser.waitUntil(
    async () => {
      if ((await readRemoteTabSnapshot(identity)).remoteSessionId) return true;
      return browser.execute(() => {
        const button = Array.from(
          document.querySelectorAll<HTMLButtonElement>('[data-testid="ssh-dialog"] button'),
        ).find(
          (item) =>
            /^(重试|重新连接|Retry|Reconnect)$/iu.test(item.innerText.trim()) && !item.disabled,
        );
        button?.click();
        return Boolean(button);
      });
    },
    { timeout: 30_000, timeoutMsg: `${caseMarker}: 原地恢复没有可用重试入口` },
  );
}
