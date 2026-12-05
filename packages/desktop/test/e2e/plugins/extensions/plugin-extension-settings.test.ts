// PLM-EXT-P2D: plugin settings and the extension's settings capability (docs/plugins/extension-host.md §16.7; storage per the CLI spec
// apps/spark-cli/docs/design/v2/plugin-compat.md「Sensitive Option Storage」）。
// Isolated HOME: two pure-JS fixture extensions (test/e2e/fixtures/fs/plugins/plugin-extension-settings/) loaded via plugins.dirs:
// - e2e-ext-settings: userConfig has a sensitive key token and a plain key region (default eu). On env.onDidChange it calls settings.get,
//   and also subscribes to settings.onDidChange. The logs carry only hasToken, token length, region and key names.
//   The view account's tools login / logout call settings.update (P4 H1, §18.1); the case calls these two tools through the sandbox page.
// - e2e-ext-settings-other: has only its own mode (default lite), verifying settings.get cannot read another plugin's values,
//   and settings.update cannot write keys that do not belong to it (tries writing on the first env, all should report invalid-input).
// Settings are saved and cleared through the real settings page (plugin management details → advanced). No model needed.
// Runtime evidence: Main logs ([extensions] / the fixture's E2E_SETTINGS_*), the isolated HOME's config.json and
// plugin-secrets.json, settings page DOM; scanning the isolated HOME and the App data directory, the token text may only appear in plugin-secrets.json.
import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  TID_NAV_PRIMARY_ITEM,
  TID_SETTINGS_BACK_BUTTON,
  TID_SIDE_PANE_EXTENSION_VIEW_ITEM,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
} from "#e2e/helpers/desktop-app";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import {
  createExtensionLog,
  evaluateInViewPage,
  openLauncher,
  openLauncherView,
  waitForViewPane,
  writePluginDirsConfig,
} from "#e2e/helpers/extension-host-views";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import {
  capturePluginManualReview,
  clickPluginControl,
  openInstalledPluginSettingsAdvanced,
  openPluginManagementSettings,
  requirePluginManualReview,
  setPluginPresentation,
  waitForPluginControl,
} from "#e2e/helpers/plugin-management-lifecycle";

const CASE_ID = "PLM-EXT-P2D";
// WDIO runs with packages/desktop as cwd; paths resolve against cwd and stay valid after the spec is promoted and moved.
const FIXTURE_ROOT = resolve(
  process.cwd(),
  "test/e2e/fixtures/fs/plugins/plugin-extension-settings",
);
const PLUGINS = ["e2e-ext-settings", "e2e-ext-settings-other"];
const PLUGIN_ID = "e2e-ext-settings@inline";
// A fresh value every run: leftover history files cannot cause false leak-scan matches.
const TOKEN = `E2E-SECRET-${randomUUID()}`;
// The second value written by settings.update (P4 H1): different from the value saved on the settings page, so scans can tell them apart.
const UPDATE_TOKEN = `E2E-UPDATE-${randomUUID()}`;
const REGION = "us-east";
const UPDATED_REGION = "ap-south";
const ACCOUNT_VIEW = `${PLUGIN_ID}/account`;

const evidence: Record<string, unknown> = {};
const log = createExtensionLog();

function cliPath(...segments: string[]): string {
  return join(getE2EAppDataPaths().homeDir, ".spark", "cli", ...segments);
}

async function seedFixtures(): Promise<void> {
  const target = join(getE2EAppDataPaths().homeDir, "fixtures", "extension-settings");
  await mkdir(target, { recursive: true });
  for (const name of PLUGINS) {
    await cp(join(FIXTURE_ROOT, name), join(target, name), { recursive: true, force: true });
  }
  await writePluginDirsConfig(
    PLUGINS.map((name) => join(target, name)),
    PLUGINS.map((name) => `${name}@inline`),
  );
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8").catch(() => "{}")) as Record<string, unknown>;
}

/** This plugin's user-level options in `~/.spark/cli/config.json`. */
async function readConfigOptions(): Promise<Record<string, unknown>> {
  const config = await readJson(cliPath("config.json"));
  const plugins = (config.plugins ?? {}) as { options?: Record<string, Record<string, unknown>> };
  return plugins.options?.[PLUGIN_ID] ?? {};
}

/** This plugin's user-level sensitive values in `~/.spark/cli/plugin-secrets.json`. */
async function readSecretOptions(): Promise<Record<string, unknown>> {
  const secrets = (await readJson(cliPath("plugin-secrets.json"))) as {
    user?: Record<string, Record<string, unknown>>;
  };
  return secrets.user?.[PLUGIN_ID] ?? {};
}

async function setConfigInput(configKey: string, value: string): Promise<void> {
  await waitForPluginControl("plugin-store-config-input", { configKey });
  const done = await browser.execute(
    (key, next) => {
      const element = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
        (candidate) =>
          candidate.dataset.testid === "plugin-store-config-input" &&
          candidate.dataset.configKey === key,
      );
      if (!(element instanceof HTMLInputElement)) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        element,
        next,
      );
      element.dispatchEvent(new InputEvent("input", { bubbles: true, data: next }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    },
    configKey,
    value,
  );
  if (!done) throw new Error(`could not set the plugin config input ${configKey}`);
}

interface ConfigUi {
  tokenInputType: string | null;
  tokenValueLength: number;
  region: string | null;
  clearKeys: string[];
  scopes: Record<string, string>;
}

/** This plugin's config area on the settings page: sensitive input type, clear button, scope marker (does not read the token value itself). */
async function readConfigUi(): Promise<ConfigUi> {
  return browser.execute((pluginId) => {
    const section = document.querySelector<HTMLElement>(
      `[data-testid="plugin-store-config"][data-plugin-id="${pluginId}"]`,
    );
    const input = (key: string) =>
      section?.querySelector<HTMLInputElement>(
        `[data-testid="plugin-store-config-input"][data-config-key="${key}"]`,
      ) ?? null;
    const scopes: Record<string, string> = {};
    for (const label of Array.from(section?.querySelectorAll<HTMLElement>("label") ?? [])) {
      const key = label.querySelector<HTMLElement>("[data-config-key]")?.dataset.configKey;
      const scope =
        label.querySelector<HTMLElement>("[data-settings-scope]")?.dataset.settingsScope;
      if (key && scope) scopes[key] = scope;
    }
    return {
      tokenInputType: input("token")?.type ?? null,
      tokenValueLength: input("token")?.value.length ?? 0,
      region: input("region")?.value ?? null,
      clearKeys: Array.from(
        section?.querySelectorAll<HTMLElement>('[data-testid="plugin-store-config-clear"]') ?? [],
      ).map((element) => element.dataset.configKey ?? ""),
      scopes,
    };
  }, PLUGIN_ID);
}

async function waitForConfigUi(
  predicate: (ui: ConfigUi) => boolean,
  message: string,
): Promise<ConfigUi> {
  let latest: ConfigUi | null = null;
  await browser.waitUntil(
    async () => {
      latest = await readConfigUi();
      return predicate(latest);
    },
    { timeout: 30000, interval: 300, timeoutMsg: `${message}: ${JSON.stringify(latest)}` },
  );
  return latest!;
}

/** Wait for a matching log line to appear after the `from` line (the startup language may already be en-US, so older probe lines do not count). */
async function waitForLogAfter(
  from: number,
  predicate: (line: string) => boolean,
  message: string,
): Promise<string> {
  let found = "";
  await browser.waitUntil(
    async () => {
      found = (await log.lines()).slice(from).find(predicate) ?? "";
      return Boolean(found);
    },
    { timeout: 30000, interval: 500, timeoutMsg: message },
  );
  return found;
}

/** Recursively find files containing needle (only reads files ≤ 20MB). */
async function findFilesContaining(root: string, needle: string): Promise<string[]> {
  const hits: string[] = [];
  const bytes = Buffer.from(needle);
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") await walk(path);
      } else if (entry.isFile()) {
        const info = await stat(path).catch(() => null);
        if (!info || info.size > 20 * 1024 * 1024) continue;
        const content = await readFile(path).catch(() => null);
        if (content?.includes(bytes)) hits.push(path);
      }
    }
  };
  await walk(root);
  return hits;
}

/** Files containing needle in the isolated HOME, the App data directory and the runtime log directory. */
async function scanLeaks(needle: string): Promise<{ roots: string[]; hits: string[] }> {
  const { homeDir, appDataDir } = getE2EAppDataPaths();
  const roots = [
    ...new Set([homeDir, appDataDir, process.env.SPARK_E2E_RUNTIME_LOG_DIR ?? ""]),
  ].filter(Boolean);
  const hits = (await Promise.all(roots.map((root) => findFilesContaining(root, needle)))).flat();
  return { roots, hits: [...new Set(hits)] };
}

/** Another plugin's user-level options in `~/.spark/cli/config.json`. */
async function readOtherConfigOptions(): Promise<Record<string, unknown>> {
  const config = await readJson(cliPath("config.json"));
  const plugins = (config.plugins ?? {}) as { options?: Record<string, Record<string, unknown>> };
  return plugins.options?.["e2e-ext-settings-other@inline"] ?? {};
}

/** The class of the first svg inside an element (Lucide icons carry `lucide-<name>`). */
async function readIconClass(selector: string): Promise<string | null> {
  return browser.execute(
    (target) => document.querySelector(target)?.querySelector("svg")?.getAttribute("class") ?? null,
    selector,
  );
}

/** Call a view tool inside the account view's sandbox page (the same path as the GitLab panel page calling login), returning CallToolResult. */
async function callAccountTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  const pane = await waitForViewPane(
    ACCOUNT_VIEW,
    (item) => item.phase === "running" && item.displayed,
    "the account view should be running",
  );
  const raw = await evaluateInViewPage<string>(
    pane.sandbox!,
    `window.zcode.ready()
      .then(() => window.zcode.callTool(${JSON.stringify(name)}, ${JSON.stringify(args)}))
      .then((result) => JSON.stringify(result))`,
  );
  if (!raw) throw new Error(`the account view did not answer the ${name} tool call`);
  return JSON.parse(raw) as unknown;
}

describe("PLM-EXT-P2D 插件设置与扩展的 settings 能力", () => {
  after(async () => {
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR ?? process.cwd(), "plm-ext-p2d-evidence.json"),
      JSON.stringify(evidence, null, 2),
    ).catch(() => undefined);
    await clearAppData();
  });

  it("敏感值存私有文件，settings.get 只给本插件，onDidChange 在保存与清除后触发", async function () {
    this.timeout(600000);
    requirePluginManualReview();
    await seedFixtures();
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: () => log.mark(),
    });
    await prepareV4ConversationE2E();
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // (a) Before saving: settings.get has only default values.
    evidence.initialProbe = await log.waitFor(
      (line) =>
        line.includes("E2E_SETTINGS_PROBE plugin=e2e-ext-settings ") &&
        line.includes("locale=zh-CN"),
      "the settings extension should read its defaults",
      60000,
    );
    expect(String(evidence.initialProbe)).toContain("hasToken=false tokenLength=0 region=eu");
    evidence.initialOtherProbe = await log.waitFor(
      (line) =>
        line.includes("E2E_SETTINGS_PROBE plugin=e2e-ext-settings-other") &&
        line.includes("locale=zh-CN"),
      "the other extension should read its own defaults",
      60000,
    );
    expect(String(evidence.initialOtherProbe)).toContain("hasToken=false mode=lite keys=mode");

    // (b) The settings page saves two keys: the plain value goes into config.json, the sensitive value only into plugin-secrets.json.
    await openPluginManagementSettings();
    await openInstalledPluginSettingsAdvanced(PLUGIN_ID);
    const before = await waitForConfigUi(
      (ui) => ui.tokenInputType !== null,
      "the plugin settings should show the config fields",
    );
    evidence.configUiBefore = before;
    expect(before.tokenInputType).toBe("password");
    expect(before.scopes).toMatchObject({ token: "default", region: "default" });
    await capturePluginManualReview(CASE_ID, "settings-before-zh-CN-zai-light");
    const linesBeforeSave = (await log.lines()).length;
    await setConfigInput("token", TOKEN);
    await setConfigInput("region", REGION);
    await clickPluginControl("plugin-store-config-save", { pluginId: PLUGIN_ID });
    await browser.waitUntil(async () => (await readConfigOptions()).region === REGION, {
      timeout: 30000,
      timeoutMsg: "region should be saved in config.json",
    });
    const configOptions = await readConfigOptions();
    const secretOptions = await readSecretOptions();
    evidence.configOptions = configOptions;
    evidence.secretKeys = Object.keys(secretOptions);
    expect(configOptions).toEqual({ region: REGION });
    expect(secretOptions.token).toBe(TOKEN);
    expect(JSON.stringify(await readJson(cliPath("config.json")))).not.toContain(TOKEN);

    // (c) onDidChange: after the save succeeds, this plugin receives the new values.
    evidence.changedLog = await log.waitFor(
      (line) => line.includes("E2E_SETTINGS_CHANGED plugin=e2e-ext-settings hasToken=true"),
      "settings.onDidChange should fire after saving",
    );
    expect(String(evidence.changedLog)).toContain(
      `tokenLength=${TOKEN.length} region=${REGION} keys=region,token`,
    );
    evidence.windowHostSettingsLog = (await log.lines()).filter((line) =>
      line.includes("[extensions] settings"),
    );

    // (e) Settings page: the sensitive value is masked, the user scope has a clear button, and the scope marker follows the source.
    const after = await waitForConfigUi(
      (ui) => ui.scopes.token === "user" && ui.scopes.region === "user",
      "the scope markers should show the user scope after saving",
    );
    evidence.configUiAfter = after;
    expect(after.tokenInputType).toBe("password");
    expect(after.clearKeys).toContain("token");
    for (const [locale, theme] of [
      ["zh-CN", "zai-light"],
      ["zh-CN", "zai-dark"],
      ["en-US", "zai-light"],
      ["en-US", "zai-dark"],
    ] as const) {
      await setPluginPresentation({ locale, theme, width: 1400, height: 900 });
      await capturePluginManualReview(CASE_ID, `settings-saved-${locale}-${theme}`);
    }

    // (d) settings.get: switching languages makes both extensions read again. The first gets the token (only its length is checked) and region; the second has only its own values.
    evidence.probeAfterSave = await waitForLogAfter(
      linesBeforeSave,
      (line) =>
        line.includes("E2E_SETTINGS_PROBE plugin=e2e-ext-settings ") &&
        line.includes("locale=en-US"),
      "the settings extension should read the saved values",
    );
    expect(String(evidence.probeAfterSave)).toContain(
      `hasToken=true tokenLength=${TOKEN.length} region=${REGION} keys=region,token`,
    );
    evidence.otherProbeAfterSave = await waitForLogAfter(
      linesBeforeSave,
      (line) =>
        line.includes("E2E_SETTINGS_PROBE plugin=e2e-ext-settings-other") &&
        line.includes("locale=en-US"),
      "the other extension should read only its own values",
    );
    expect(String(evidence.otherProbeAfterSave)).toContain("hasToken=false mode=lite keys=mode");
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // (g) Clear the sensitive value: both places delete it, onDidChange fires once more, hasToken=false.
    const changedBefore = (await log.lines()).filter((line) =>
      line.includes("E2E_SETTINGS_CHANGED"),
    ).length;
    await clickPluginControl("plugin-store-config-clear", {
      pluginId: PLUGIN_ID,
      configKey: "token",
    });
    await clickPluginControl("plugin-store-config-save", { pluginId: PLUGIN_ID });
    await browser.waitUntil(async () => !("token" in (await readSecretOptions())), {
      timeout: 30000,
      timeoutMsg: "the cleared token should leave plugin-secrets.json",
    });
    evidence.clearedLog = await log.waitFor(
      (line) =>
        line.includes("E2E_SETTINGS_CHANGED plugin=e2e-ext-settings hasToken=false") &&
        line.includes(`region=${REGION}`),
      "settings.onDidChange should fire after clearing the token",
    );
    expect(
      (await log.lines()).filter((line) => line.includes("E2E_SETTINGS_CHANGED")).length,
    ).toBeGreaterThan(changedBefore);
    expect(await readConfigOptions()).toEqual({ region: REGION });
    const cleared = await waitForConfigUi(
      (ui) => ui.scopes.token === "default",
      "the token scope marker should fall back to default after clearing",
    );
    evidence.configUiCleared = cleared;
    await capturePluginManualReview(CASE_ID, "settings-cleared-zh-CN-zai-light");

    // (h) settings.update (P4 H1, §18.1): the view tool login writes the sensitive key. It only goes into plugin-secrets.json, and onDidChange fires.
    // The view lives in the conversation main view's sidebar: close the settings page first.
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
      timeout: 15000,
      timeoutMsg: "the settings back button should be visible",
    });
    const linesBeforeLogin = (await log.lines()).length;
    // H4 (§18.1): the launch page entry, nav entry and view tab use the GitLab sample's icons (log-in, git-merge, git-pull-request),
    // never falling back to the generic plugin icon. Read the svg class Lucide renders.
    await openLauncher();
    evidence.icons = {
      launcher: await readIconClass(
        `[data-testid="${TID_SIDE_PANE_EXTENSION_VIEW_ITEM}"][data-side-pane-open-tab-item="extension-view:${ACCOUNT_VIEW}"]`,
      ),
      nav: await readIconClass(
        `[data-testid="${TID_NAV_PRIMARY_ITEM}"][data-extension-item="${PLUGIN_ID}/nav"]`,
      ),
    };
    await openLauncherView(ACCOUNT_VIEW);
    const loginResult = await callAccountTool("login", { token: UPDATE_TOKEN });
    (evidence.icons as Record<string, string | null>).tab = await readIconClass(
      `[data-side-pane-tab-id="extension-view:${ACCOUNT_VIEW}"]`,
    );
    expect(evidence.icons).toMatchObject({
      launcher: expect.stringContaining("lucide-log-in"),
      nav: expect.stringContaining("lucide-git-merge"),
      tab: expect.stringContaining("lucide-git-pull-request"),
    });
    evidence.loginResult = loginResult;
    expect(JSON.stringify(loginResult)).toContain('"ok":true');
    expect(JSON.stringify(loginResult)).not.toContain(UPDATE_TOKEN);
    await browser.waitUntil(async () => (await readSecretOptions()).token === UPDATE_TOKEN, {
      timeout: 30000,
      timeoutMsg: "settings.update should store the token in plugin-secrets.json",
    });
    expect(await readConfigOptions()).toEqual({ region: REGION });
    expect(JSON.stringify(await readJson(cliPath("config.json")))).not.toContain(UPDATE_TOKEN);
    evidence.updateChangedLog = await waitForLogAfter(
      linesBeforeLogin,
      (line) =>
        line.includes("E2E_SETTINGS_CHANGED plugin=e2e-ext-settings hasToken=true") &&
        line.includes(`tokenLength=${UPDATE_TOKEN.length} region=${REGION}`),
      "settings.onDidChange should fire after settings.update",
    );
    evidence.updateServiceLog = (await log.lines())
      .slice(linesBeforeLogin)
      .filter(
        (line) => line.includes("[extensions] settings") || line.includes("E2E_SETTINGS_UPDATE"),
      );
    expect(JSON.stringify(evidence.updateServiceLog)).toContain(
      `settings update plugin=${PLUGIN_ID} keys=1 cleared=0`,
    );
    await capturePluginManualReview(CASE_ID, "settings-update-account-view-zh-CN-zai-light");
    await setPluginPresentation({ locale: "en-US", theme: "zai-dark", width: 1400, height: 900 });
    await capturePluginManualReview(CASE_ID, "settings-update-account-view-en-US-zai-dark");
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // (i) Only its own plugin writes: the second extension writing a token that does not belong to it, and writing a wrongly-typed mode, both report invalid-input and nothing is written.
    evidence.foreignTokenLog = await log.waitFor(
      (line) => line.includes("E2E_SETTINGS_FOREIGN token "),
      "the other extension should try to write a foreign key",
    );
    expect(String(evidence.foreignTokenLog)).toContain("code=invalid-input");
    evidence.foreignTypeLog = await log.waitFor(
      (line) => line.includes("E2E_SETTINGS_FOREIGN mode-type "),
      "the other extension should try to write a wrong value type",
    );
    expect(String(evidence.foreignTypeLog)).toContain("code=invalid-input");
    expect(await readOtherConfigOptions()).toEqual({});
    expect((await readSecretOptions()).token).toBe(UPDATE_TOKEN);

    // (j) No leak after writing: the new token text exists only in plugin-secrets.json.
    const updateScan = await scanLeaks(UPDATE_TOKEN);
    evidence.updateTokenHits = updateScan.hits;
    expect(updateScan.hits).toEqual([cliPath("plugin-secrets.json")]);

    // (k) settings.update clear: logout deletes both places, and onDidChange fires once more with hasToken=false.
    const linesBeforeLogout = (await log.lines()).length;
    const logoutResult = await callAccountTool("logout", {});
    evidence.logoutResult = logoutResult;
    expect(JSON.stringify(logoutResult)).toContain('"ok":true');
    await browser.waitUntil(async () => !("token" in (await readSecretOptions())), {
      timeout: 30000,
      timeoutMsg: "settings.update clear should remove the token from plugin-secrets.json",
    });
    expect(await readConfigOptions()).toEqual({ region: REGION });
    evidence.logoutChangedLog = await waitForLogAfter(
      linesBeforeLogout,
      (line) =>
        line.includes("E2E_SETTINGS_CHANGED plugin=e2e-ext-settings hasToken=false") &&
        line.includes(`region=${REGION}`),
      "settings.onDidChange should fire after clearing through settings.update",
    );

    // (m) settings.update writing a plain key: only goes into plugins.options in config.json, never plugin-secrets.json; onDidChange fires.
    // Host behavior, previously asserted only by the sample plugin case PLM-JARVIS-2 (Jarvis's settings panel saves plain settings like the model).
    const linesBeforeRegion = (await log.lines()).length;
    const regionResult = await callAccountTool("setRegion", { region: UPDATED_REGION });
    evidence.regionResult = regionResult;
    expect(JSON.stringify(regionResult)).toContain('"ok":true');
    await browser.waitUntil(async () => (await readConfigOptions()).region === UPDATED_REGION, {
      timeout: 30000,
      timeoutMsg: "settings.update should store the normal key in config.json",
    });
    expect(await readConfigOptions()).toEqual({ region: UPDATED_REGION });
    expect(Object.keys(await readSecretOptions())).not.toContain("region");
    evidence.regionChangedLog = await waitForLogAfter(
      linesBeforeRegion,
      (line) =>
        line.includes("E2E_SETTINGS_CHANGED plugin=e2e-ext-settings hasToken=false") &&
        line.includes(`region=${UPDATED_REGION}`),
      "settings.onDidChange should fire after settings.update wrote the normal key",
    );

    // (f) Logs and other files leak nothing: neither token's text appears in the App / CLI logs or data directories (plugin-secrets.json is already cleared).
    const scan = await scanLeaks(TOKEN);
    const updateScanAfterClear = await scanLeaks(UPDATE_TOKEN);
    evidence.tokenScanRoots = scan.roots;
    evidence.tokenLeaks = scan.hits;
    evidence.updateTokenLeaksAfterClear = updateScanAfterClear.hits;
    expect(scan.hits).toEqual([]);
    expect(updateScanAfterClear.hits).toEqual([]);
  });
});
