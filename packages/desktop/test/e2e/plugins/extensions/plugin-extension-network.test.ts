// PLM-EXT-H3: the extension process's network follows the settings page (docs/plugins/extension-host.md §12.1, §18.1 H3, §18.4 GitLab step 2).
// Isolated HOME: the pure-JS fixture extension e2e-ext-network (test/e2e/fixtures/fs/plugins/plugin-extension-network/) is loaded via
// plugins.dirs, and on activation it requests https://gitlab.e2e.example.invalid/api/v4/version with the global fetch.
// The case runs an E2E capture proxy (MITM, its own CA, fixed responses for this address), fills proxy, No Proxy and a custom certificate on the real settings page,
// and applies each change via the command center's 「重新加载扩展」 ("Reload extension"):
//   a No proxy on the settings page: keeps the allowlisted variables from Main's environment (WDIO's upstream capture proxy in capture mode); this case's proxy receives no request.
//   b Proxy only: the request goes through the proxy, but the proxy's certificate is untrusted and it fails with a TLS error; the proxy log has no such request.
//   c Proxy + custom certificate: the request succeeds and gets the fixed response; the proxy log has it.
// No model needed. Runtime evidence: Main logs (the [extension-host] network lines and the fixture's E2E_NETWORK_*), capture records, settings files.
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  readSettings,
  seedSettings,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import { createExtensionLog, writePluginDirsConfig } from "#e2e/helpers/extension-host-views";
import {
  DEFAULT_E2E_NETWORK_CAPTURE_NO_PROXY,
  startE2ENetworkCaptureProxy,
  type E2ENetworkCaptureArtifact,
  type E2ENetworkCaptureProxy,
} from "#e2e/helpers/network-capture-proxy";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import {
  capturePluginManualReview,
  requirePluginManualReview,
  setPluginPresentation,
} from "#e2e/helpers/plugin-management-lifecycle";

const CASE_ID = "PLM-EXT-H3";
// WDIO runs with packages/desktop as cwd; paths resolve against cwd and stay valid after the spec is promoted and moved.
const FIXTURE_ROOT = resolve(
  process.cwd(),
  "test/e2e/fixtures/fs/plugins/plugin-extension-network",
);
const PLUGIN = "e2e-ext-network";
const PLUGIN_ID = `${PLUGIN}@inline`;
const TARGET_HOST = "gitlab.e2e.example.invalid";
const TARGET_PATH = "/api/v4/version";
const MOCK_BODY = JSON.stringify({ version: "E2E_GITLAB_VERSION" });
// The same direct-connect list as other capture cases: the local machine and the sites E2E depends on bypass the proxy.
const NO_PROXY = DEFAULT_E2E_NETWORK_CAPTURE_NO_PROXY;
/** A stable segment of the settings page input's placeholder text (identical in Chinese and English). */
const PROXY_PLACEHOLDER = "127.0.0.1:7890";
const CA_PLACEHOLDER = "root-ca.pem";
const NO_PROXY_PLACEHOLDER = "*.corp.com";

const evidence: Record<string, unknown> = {};
const log = createExtensionLog();
let proxy: E2ENetworkCaptureProxy | null = null;

async function seedFixture(): Promise<void> {
  const target = join(getE2EAppDataPaths().homeDir, "fixtures", "extension-network");
  await mkdir(target, { recursive: true });
  await cp(join(FIXTURE_ROOT, PLUGIN), join(target, PLUGIN), { recursive: true, force: true });
  await writePluginDirsConfig([join(target, PLUGIN)], [PLUGIN_ID]);
}

async function openGeneralSettings(): Promise<void> {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, {
    timeout: 15000,
    timeoutMsg: "the settings button should be visible",
  });
  await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 15000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "general"), {
    timeout: 15000,
    timeoutMsg: "settings should expose the general section",
  });
}

async function closeSettings(): Promise<void> {
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
    timeout: 15000,
    timeoutMsg: "the settings back button should be visible",
  });
}

/** One row of the settings page network card: find the input by placeholder text, fill the value, then click the same row's 「保存」 ("Save") (enabled only after input). */
async function saveNetworkSetting(placeholder: string, value: string): Promise<void> {
  const typed = await browser.execute(
    (hint, next) => {
      const input = Array.from(document.querySelectorAll<HTMLInputElement>("input")).find(
        (element) => (element.placeholder ?? "").includes(hint),
      );
      if (!input) return false;
      input.scrollIntoView({ block: "center" });
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, next);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, data: next }));
      return true;
    },
    placeholder,
    value,
  );
  if (!typed) throw new Error(`the settings page should show the input "${placeholder}"`);
  await browser.waitUntil(
    async () =>
      browser.execute((hint) => {
        const input = Array.from(document.querySelectorAll<HTMLInputElement>("input")).find(
          (element) => (element.placeholder ?? "").includes(hint),
        );
        const button = input?.closest(".border-t")?.querySelector<HTMLButtonElement>("button");
        if (!button || button.disabled) return false;
        button.click();
        return true;
      }, placeholder),
    { timeout: 10000, timeoutMsg: `the save button for "${placeholder}" should be enabled` },
  );
}

async function runReloadFromCommandCenter(): Promise<void> {
  await $('[data-testid="sidebar-search-open"]').click();
  const input = $('[role="dialog"] [cmdk-input]');
  await input.waitForDisplayed({ timeout: 10000 });
  await input.setValue(">重新加载扩展");
  await browser.waitUntil(
    async () =>
      browser.execute(() => {
        const item = Array.from(
          document.querySelectorAll<HTMLElement>('[role="dialog"] [cmdk-item]'),
        ).find((element) => /重新加载扩展|Reload extensions/.test(element.textContent ?? ""));
        if (!item) return false;
        item.click();
        return true;
      }),
    { timeout: 10000, timeoutMsg: "command center should list 重新加载扩展" },
  );
}

async function waitForLogAfter(
  from: number,
  predicate: (line: string) => boolean,
  message: string,
  timeout = 60000,
): Promise<string> {
  let found = "";
  await browser.waitUntil(
    async () => {
      found = (await log.lines()).slice(from).find(predicate) ?? "";
      return Boolean(found);
    },
    { timeout, interval: 500, timeoutMsg: message },
  );
  return found;
}

/** Entries in the capture proxy's log that requested the target address. */
async function targetRecords(): Promise<E2ENetworkCaptureArtifact["records"]> {
  if (!proxy) return [];
  const artifact = JSON.parse(
    await readFile(proxy.artifactPath, "utf8").catch(() => '{"records":[]}'),
  ) as E2ENetworkCaptureArtifact;
  return artifact.records.filter(
    (record) => record.host === TARGET_HOST && record.path === TARGET_PATH,
  );
}

/** Wait for a new generation of the extension process to report its network source and fetch result. */
async function waitForGeneration(from: number, label: string) {
  const network = await waitForLogAfter(
    from,
    (line) =>
      line.includes("[extension-host]") && / network proxy=\w+ noProxy=\w+ ca=\w+/.test(line),
    `${label}: the supervisor should log the network sources`,
  );
  const env = await waitForLogAfter(
    from,
    (line) => line.includes("E2E_NETWORK_ENV"),
    `${label}: the extension should log its network environment`,
  );
  const fetched = await waitForLogAfter(
    from,
    (line) => line.includes("E2E_NETWORK_FETCH"),
    `${label}: the extension should finish its fetch`,
  );
  const proxyLog = await waitForLogAfter(
    from,
    (line) => line.includes("environment proxy:"),
    `${label}: the extension host should log the environment proxy`,
  );
  return { network, env, fetched, proxyLog };
}

describe("PLM-EXT-H3 扩展进程的网络跟随设置页", () => {
  after(async () => {
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR ?? process.cwd(), "plm-ext-h3-evidence.json"),
      JSON.stringify(evidence, null, 2),
    ).catch(() => undefined);
    await proxy?.stop();
    proxy = null;
    await clearAppData();
  });

  it("代理与自定义证书从设置页进入扩展进程，重新加载扩展后生效", async function () {
    this.timeout(600000);
    requirePluginManualReview();
    const artifactDir = process.env.SPARK_E2E_ARTIFACT_DIR ?? process.cwd();
    proxy = await startE2ENetworkCaptureProxy({
      artifactPath: join(artifactDir, "plm-ext-h3-network-capture.json"),
      caDir: join(artifactDir, "plm-ext-h3-ca"),
      responseMocks: [
        {
          host: TARGET_HOST,
          method: "GET",
          path: TARGET_PATH,
          body: MOCK_BODY,
          headers: { "content-type": "application/json" },
        },
      ],
    });
    evidence.proxyUrl = proxy.proxyUrl;
    evidence.caCertPath = proxy.caCertPath;
    await seedFixture();
    // Fix reason (evidence from the first run: gen=1 already had proxy=settings ca=settings): manual-review defaults to capture mode,
    // and WDIO writes its own upstream capture proxy and CA into setting.json for the agent at worker start. This case starts from "no proxy on the settings page",
    // so these three items are cleared after the old process exits and before the new one starts; this case sends no model requests.
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: async () => {
        evidence.harnessNetworkSettings = await readSettings().then((settings) => ({
          httpProxy: Boolean(settings.httpProxy),
          httpProxyNoProxy: Boolean(settings.httpProxyNoProxy),
          httpProxyCaCertPath: Boolean(settings.httpProxyCaCertPath),
        }));
        await seedSettings({
          httpProxy: undefined,
          httpProxyNoProxy: undefined,
          httpProxyCaCertPath: undefined,
        });
        await log.mark();
      },
    });
    await prepareV4ConversationE2E();
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // Main's environment may already carry a proxy and CA: in capture mode WDIO writes the upstream capture proxy's variables into its own environment, and Electron inherits it.
    // The extension process's proxy, No Proxy and CA come only from the settings page (same as the CLI, a user decision): none of these variables from Main's environment are passed.
    // Record here whether Main's environment has them, proving (a)'s direct connection is not because the environment was empty to begin with.
    const envProxy = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].some(
      (key) => process.env[key],
    );
    const envNoProxy = ["NO_PROXY", "no_proxy"].some((key) => process.env[key]);
    const envCa = Boolean(process.env.NODE_EXTRA_CA_CERTS);
    evidence.mainEnvNetwork = { envProxy, envNoProxy, envCa };

    // (a) No proxy on the settings page: direct connection (.invalid does not resolve), and the extension process has no proxy or CA variables. This case's proxy receives no request.
    const direct = await waitForGeneration(0, "without a settings proxy");
    evidence.direct = direct;
    expect(direct.network).toContain("network proxy=none noProxy=none ca=none");
    expect(direct.env).not.toMatch(
      /(HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy|NODE_EXTRA_CA_CERTS)=set/,
    );
    expect(direct.proxyLog).toContain("environment proxy: not configured");
    expect(direct.fetched).not.toContain("E2E_GITLAB_VERSION");
    expect(await targetRecords()).toEqual([]);

    // (b) Fill proxy and No Proxy on the settings page, reload the extension: the request goes through this case's proxy, but its certificate is untrusted and it fails with a TLS error.
    await openGeneralSettings();
    await saveNetworkSetting(PROXY_PLACEHOLDER, proxy.proxyUrl);
    await saveNetworkSetting(NO_PROXY_PLACEHOLDER, NO_PROXY);
    await browser.waitUntil(
      async () => {
        const settings = await readSettings();
        return settings.httpProxy === proxy?.proxyUrl && settings.httpProxyNoProxy === NO_PROXY;
      },
      { timeout: 15000, timeoutMsg: "the proxy and No Proxy should be saved in setting.json" },
    );
    await closeSettings();
    const linesBeforeProxy = (await log.lines()).length;
    await runReloadFromCommandCenter();
    const proxied = await waitForGeneration(linesBeforeProxy, "with a proxy and no CA");
    evidence.proxiedWithoutCa = proxied;
    expect(proxied.network).toContain("network proxy=settings noProxy=settings ca=none");
    expect(proxied.env).toContain(
      "HTTPS_PROXY=set https_proxy=set HTTP_PROXY=set http_proxy=set NO_PROXY=set no_proxy=set",
    );
    expect(proxied.proxyLog).toContain("environment proxy: enabled noProxy=set");
    expect(proxied.fetched).toMatch(/E2E_NETWORK_FETCH error code=\S*(CERT|SIGNATURE|SELF_SIGNED)/);
    expect(await targetRecords()).toEqual([]);

    // (c) Also fill the custom certificate (the proxy's CA), reload the extension: the request succeeds, and the proxy log has it.
    await openGeneralSettings();
    await saveNetworkSetting(CA_PLACEHOLDER, proxy.caCertPath);
    await browser.waitUntil(
      async () => (await readSettings()).httpProxyCaCertPath === proxy?.caCertPath,
      { timeout: 15000, timeoutMsg: "the custom certificate should be saved in setting.json" },
    );
    await capturePluginManualReview(CASE_ID, "network-settings-zh-CN-zai-light");
    await setPluginPresentation({ locale: "en-US", theme: "zai-dark", width: 1400, height: 900 });
    await browser.execute((hint) => {
      Array.from(document.querySelectorAll<HTMLInputElement>("input"))
        .find((element) => (element.placeholder ?? "").includes(hint))
        ?.scrollIntoView({ block: "center" });
    }, CA_PLACEHOLDER);
    await capturePluginManualReview(CASE_ID, "network-settings-en-US-zai-dark");
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    await closeSettings();
    const linesBeforeCa = (await log.lines()).length;
    await runReloadFromCommandCenter();
    const trusted = await waitForGeneration(linesBeforeCa, "with a proxy and the CA");
    evidence.proxiedWithCa = trusted;
    expect(trusted.network).toContain("network proxy=settings noProxy=settings ca=settings");
    expect(trusted.env).toContain("NODE_EXTRA_CA_CERTS=set");
    expect(trusted.fetched).toContain("E2E_NETWORK_FETCH ok status=200");
    expect(trusted.fetched).toContain("E2E_GITLAB_VERSION");
    let records: Awaited<ReturnType<typeof targetRecords>> = [];
    await browser.waitUntil(
      async () => {
        records = await targetRecords();
        return records.some((record) => record.status === "complete");
      },
      { timeout: 15000, timeoutMsg: "the proxy should record the extension's request" },
    );
    evidence.proxyRecords = records.map(({ host, path, method, protocol, status, statusCode }) => ({
      host,
      path,
      method,
      protocol,
      status,
      statusCode,
    }));
    expect(records[0]).toMatchObject({ protocol: "https", method: "GET", statusCode: 200 });

    // The logs carry neither the proxy address nor the certificate path (the proxy address may embed credentials).
    const networkLines = (await log.lines()).filter(
      (line) => line.includes(" network proxy=") || line.includes("environment proxy:"),
    );
    evidence.networkLines = networkLines;
    expect(JSON.stringify(networkLines)).not.toContain(proxy.proxyUrl);
    expect(JSON.stringify(networkLines)).not.toContain(proxy.caCertPath);
  });
});
