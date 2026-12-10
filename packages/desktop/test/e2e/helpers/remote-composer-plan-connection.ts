import { createServer, request as httpRequest, type Server } from "node:http";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BUILTIN_MODEL_PROVIDER_IDS } from "@spark/shared";
import {
  TID_CHAT_MODEL_SELECT_TRIGGER,
  TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM,
  TID_MODEL_PROVIDER_CONNECTION_MODE_TRIGGER,
  TID_MODEL_PROVIDER_NAV_ITEM,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  TID_V4_MODEL_CONFIG,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clickTestIdByDom,
  getE2EAppDataPaths,
  quitElectronAppGracefully,
  waitForDefaultWorkspaceReady,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";
import { execInRemoteContainer, readRemoteContainerFile } from "#e2e/helpers/remote-docker-target";
import { sel } from "#e2e/helpers/selectors";

/**
 * Steps shared by the remote Composer plan connection cases (RPR-01 / RPR-02).
 * Local and remote share the same account plan mock; remote assertions read the container's setting.json,
 * and sync counts read the Provisioning results with trigger=account-settings in the local Main log.
 */
const APP_DATA_PATHS = getE2EAppDataPaths();
const SETTINGS_FILE = join(APP_DATA_PATHS.appDataDir, "setting.json");
export const REMOTE_DATA_DIR = "/home/dev/.spark/v2";
const REMOTE_SETTINGS_FILE = `${REMOTE_DATA_DIR}/setting.json`;
export const INDIVIDUAL_PROVIDER_ID = BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan;
const BIGMODEL_ACCOUNT_NAV_KEY = `preset:${BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan}`;
export const TEAM_PLAN_KEY = "team:bigmodel:product-team-a:org-team-a:proj-team-a";
export const PERSONAL_PLAN_CONNECTION_KEY = `coding-plan:${INDIVIDUAL_PROVIDER_ID}`;
export const SYNC_TIMEOUT_MS = 120_000;
const COMPOSER_PROVIDER_LOADING = '[data-testid="composer-provider-loading"]';

export interface ProvisioningLogEntry {
  environmentKey: string;
  trigger: string;
  status: string;
  durationMs?: number;
  errorCode?: string;
}

/** Read the Provisioning results in this run's Main log; only account-settings-triggered rounds are counted. */
export async function readAccountSettingsSyncs(
  caseMarker: string,
): Promise<ProvisioningLogEntry[]> {
  const directory = await browser.electron.execute(() => process.env.SPARK_E2E_RUNTIME_LOG_DIR);
  if (!directory) throw new Error(`${caseMarker}: 缺少本次 Main 日志目录`);
  const markers = [
    "[provider-provisioning] Environment sync completed ",
    "[provider-provisioning] Environment sync did not apply ",
  ];
  const contents = await Promise.all(
    (await readdir(directory))
      .filter((name) => name.endsWith(".log"))
      .map((name) => readFile(join(directory, name), "utf8")),
  );
  return contents
    .flatMap((content) =>
      content.split("\n").flatMap((line) => {
        for (const marker of markers) {
          const at = line.indexOf(marker);
          if (at >= 0) return [JSON.parse(line.slice(at + marker.length)) as ProvisioningLogEntry];
        }
        return [];
      }),
    )
    .filter((entry) => entry.trigger === "account-settings");
}

export async function waitForAccountSettingsSyncs(
  caseMarker: string,
  count: number,
  timeoutMsg: string,
) {
  await browser.waitUntil(
    async () => (await readAccountSettingsSyncs(caseMarker)).length >= count,
    { timeout: SYNC_TIMEOUT_MS, timeoutMsg: `${caseMarker}: ${timeoutMsg}` },
  );
  return await readAccountSettingsSyncs(caseMarker);
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function writeJsonPatch(path: string, patch: Record<string, unknown>) {
  await mkdir(join(APP_DATA_PATHS.storageRoot, "v2"), { recursive: true });
  await writeFile(path, JSON.stringify({ ...(await readJson(path)), ...patch }, null, 2), "utf8");
}

export async function readLocalAccountSettings() {
  const settings = await readJson(SETTINGS_FILE);
  return {
    providerFamilyDomain: settings.providerFamilyDomain,
    providerFamilyDomainUpdatedAt: settings.providerFamilyDomainUpdatedAt,
    selection: (settings.providerFamilyConnectionSelections as Record<string, unknown> | undefined)
      ?.bigmodel as { kind?: string } | undefined,
  };
}

export async function readRemoteSelectionKind(container: string): Promise<string | undefined> {
  try {
    const settings = JSON.parse(
      await readRemoteContainerFile(container, REMOTE_SETTINGS_FILE),
    ) as Record<string, unknown>;
    const selections = settings.providerFamilyConnectionSelections as
      | Record<string, { kind?: string }>
      | undefined;
    return selections?.bigmodel?.kind;
  } catch {
    return undefined;
  }
}

export async function seedSignedInIndividualPlan(caseMarker: string) {
  const mockBaseUrl = process.env.SPARK_E2E_CODING_PLAN_MOCK_URL?.trim();
  if (!mockBaseUrl) throw new Error(`${caseMarker}: 缺少账号套餐 mock 地址`);
  // Changing settings while the old Electron is still alive gets overwritten by the exit-stage write-back; exit first, then write the fixture, then rebuild the app.
  await quitElectronAppGracefully();
  const scenario = await fetch(`${mockBaseUrl}/__e2e/coding-plan/scenario`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scenario: "both", faultMode: "none", providerResponsive: false }),
  });
  if (!scenario.ok) throw new Error(`${caseMarker}: 切换套餐 mock 场景失败 ${scenario.status}`);
  await writeJsonPatch(APP_DATA_PATHS.credentialsFile, {
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "e2e-bigmodel-oauth-token",
    "oauth:bigmodel:user_info": JSON.stringify({
      displayName: "BigModel E2E",
      id: "bigmodel-e2e-user",
      username: "bigmodel-e2e-user",
    }),
    zcodejwttoken: "",
  });
  await writeJsonPatch(SETTINGS_FILE, {
    providerFamilyConnectionSelections: { bigmodel: { kind: "individual-coding-plan" } },
    providerFamilyDomain: "bigmodel",
    providerFamilyDomainMigrated: true,
    lastWorkspaceSession: [
      { kind: "local", workspacePath: DEFAULT_WORKSPACE, workspacePurpose: "project" },
    ],
    lastActiveTabIndex: 0,
  });
  await browser.reloadSession();
  await skipOccupationOnboardingIfPresent();
  await waitForDefaultWorkspaceReady(60_000);
}

async function openComposerProviderList() {
  const trigger = $(sel(TID_CHAT_MODEL_SELECT_TRIGGER));
  await trigger.waitForClickable({ timeout: 60_000 });
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  const provider = $('[data-testid="composer-provider-trigger"]');
  await provider.waitForClickable({ timeout: 60_000 });
  await provider.click();
}

/** Open the provider list and click the target row; returns the click moment. */
export async function clickComposerProviderRow(
  caseMarker: string,
  providerId: string,
  label: string,
): Promise<number> {
  await openComposerProviderList();
  const row = $(
    `[data-composer-provider-list] [data-model-provider-key="registry-provider:${providerId}"]`,
  );
  await row.waitForClickable({
    timeout: 60_000,
    timeoutMsg: `${caseMarker}: 供应商列表没有 ${label}`,
  });
  const startedAt = Date.now();
  await row.click();
  return startedAt;
}

export async function isComposerProviderLoading(): Promise<boolean> {
  return await $(COMPOSER_PROVIDER_LOADING).isExisting();
}

export async function readComposerProviderId(): Promise<string | null> {
  return await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider");
}

/** Click the provider row, wait until the display switches to the target Provider and the connection loading ends; returns the click-to-completion duration. */
export async function switchComposerProvider(
  caseMarker: string,
  providerId: string,
  label: string,
): Promise<number> {
  const startedAt = await clickComposerProviderRow(caseMarker, providerId, label);
  await browser.waitUntil(async () => (await readComposerProviderId()) === providerId, {
    timeout: SYNC_TIMEOUT_MS,
    timeoutMsg: `${caseMarker}: 没有切到 ${label}`,
  });
  await browser.waitUntil(async () => !(await isComposerProviderLoading()), {
    timeout: SYNC_TIMEOUT_MS,
    timeoutMsg: `${caseMarker}: 切到 ${label} 后 loading 未结束`,
  });
  const durationMs = Date.now() - startedAt;
  expect(await $('[role="alert"]').isExisting()).toBe(false);
  await closeComposerMenus();
  return durationMs;
}

/**
 * Close the Composer model menu. Reason: after picking a model the menu stays open by design, and pressing Escape twice on a fixed count occasionally closes only the submenu,
 * leaving an overlay that covers the settings page controls opened next. Close one by one by the trigger's aria-expanded.
 */
export async function closeComposerMenus() {
  const trigger = $(sel(TID_CHAT_MODEL_SELECT_TRIGGER));
  await browser.waitUntil(
    async () => {
      if ((await trigger.getAttribute("aria-expanded")) !== "true") return true;
      await browser.keys("Escape");
      return false;
    },
    { timeout: 15_000, interval: 300, timeoutMsg: "Composer 模型菜单没有关闭" },
  );
}

/** Switch the BigModel connection method from the settings page; the settings page writes only root settings, the remote is pushed by account-settings Provisioning. */
export async function selectConnectionModeInSettings(caseMarker: string, optionKey: string) {
  if (
    !(await $(sel(TID_SETTINGS_PAGE))
      .isDisplayed()
      .catch(() => false))
  ) {
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 30_000 });
    await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 30_000 });
  }
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "modelProvider"), { timeout: 30_000 });
  await clickTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, BIGMODEL_ACCOUNT_NAV_KEY), {
    timeout: 30_000,
    timeoutMsg: `${caseMarker}: 设置页没有 BigModel 供应商`,
  });
  const trigger = $(sel(TID_MODEL_PROVIDER_CONNECTION_MODE_TRIGGER));
  await trigger.waitForClickable({ timeout: 30_000 });
  await trigger.click();
  const option = $(sel(testId(TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM, optionKey)));
  await option.waitForDisplayed({
    timeout: 30_000,
    timeoutMsg: `${caseMarker}: 没有连接方式 ${optionKey}`,
  });
  await option.click();
}

export async function closeSettingsPage(caseMarker: string) {
  if (
    await $(sel(TID_SETTINGS_PAGE))
      .isDisplayed()
      .catch(() => false)
  ) {
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 15_000 });
    await browser.waitUntil(
      async () =>
        !(await $(sel(TID_SETTINGS_PAGE))
          .isDisplayed()
          .catch(() => false)),
      { timeout: 15_000, timeoutMsg: `${caseMarker}: 设置页没有关闭` },
    );
  }
}

/** For failure triage: whether the container can reach the account mock, and account plan related lines in the remote log. No credentials or bodies collected. */
export async function collectRemoteDiagnostics(container: string) {
  const mockPort = new URL(process.env.SPARK_E2E_CODING_PLAN_MOCK_URL ?? "http://127.0.0.1:0").port;
  const run = async (script: string) => {
    try {
      const result = await execInRemoteContainer(container, ["bash", "-c", script]);
      return (result.stdout + result.stderr).slice(-6000);
    } catch (error) {
      return `failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  };
  return {
    mockProbe: await run(
      `exec 3<>/dev/tcp/127.0.0.1/${mockPort} && printf 'GET /__e2e/coding-plan/requests HTTP/1.0\\r\\n\\r\\n' >&3 && head -c 300 <&3`,
    ),
    logFiles: await run(
      "find /home/dev/.spark -maxdepth 5 -type f \\( -name '*.log' -o -name '*.jsonl' \\) | head -40",
    ),
    accountLines: await run(
      "find /home/dev/.spark -maxdepth 5 -type f \\( -name '*.log' -o -name '*.jsonl' \\) -print0 | xargs -0 grep -h -E 'coding-plan-availability|billing/balance|account-provider|provider-provisioning|entitle' 2>/dev/null | tail -40 | cut -c1-400",
    ),
  };
}

export interface DelayedHttpProxy {
  readonly baseURL: string;
  /** Each request arriving afterwards waits delayMs before being forwarded; 0 means pass-through. */
  setDelay(delayMs: number): void;
  /** The number of forwarded requests (including pass-through), confirming remote requests really go through the proxy. */
  readonly forwardedCount: () => number;
  close(): Promise<void>;
}

/**
 * Host-side HTTP delay proxy: placed only behind the remote's reverse tunnel, slowing only the remote's requests to the account mock,
 * while the local root Host still connects to the mock directly. Delays per request (not per TCP connection), so keep-alive reused connections are delayed too.
 */
export async function startDelayedHttpProxy(targetBaseURL: string): Promise<DelayedHttpProxy> {
  const target = new URL(targetBaseURL);
  let delayMs = 0;
  let forwarded = 0;
  const server: Server = createServer((incoming, outgoing) => {
    const wait = delayMs;
    const forward = () => {
      forwarded += 1;
      const upstream = httpRequest(
        {
          host: target.hostname,
          port: target.port,
          method: incoming.method,
          path: incoming.url,
          headers: { ...incoming.headers, host: target.host },
        },
        (response) => {
          outgoing.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(outgoing);
        },
      );
      upstream.on("error", () => {
        if (!outgoing.headersSent) outgoing.writeHead(502);
        outgoing.end();
      });
      incoming.pipe(upstream);
    };
    if (wait > 0) setTimeout(forward, wait);
    else forward();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("延迟代理没有监听端口");
  return {
    baseURL: `http://127.0.0.1:${address.port}`,
    setDelay: (value) => {
      delayMs = value;
    },
    forwardedCount: () => forwarded,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
