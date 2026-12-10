// PLM-EXT-P3A: extension session read permission (docs/plugins/extension-host.md §17.2, §17.3, §17.7, §17.8, §17.10 step 1).
// Isolated HOME: three pure-JS fixture extensions (test/e2e/fixtures/fs/plugins/plugin-extension-sessions/) loaded via plugins.dirs:
// - e2e-ext-sessions: the manifest declares grants ["sessions.read"]. On activation and on every language change it calls ctx.sessions.listSessions
//   and readSession(view: messages); the logs carry only counts, roles, ids and whether the test marker is present.
// - e2e-ext-sessions-nogrant: declares no grants; calls should report not-declared.
// - e2e-ext-sessions-late: an extension with code, initially disabled; while another extension holds the session permission, enabling it needs confirmation first.
// The formal session is created with replay: the prompt carries upstream-e2e-ok, matching upstream-provider-basic in provider-basic.json.
// Runtime evidence: Main logs ([extensions] / [extension-slots] / the fixture's E2E_SESSIONS_*), the isolated HOME's
// ~/.spark/v2/extensions/grants.json and audit/*.jsonl, and the launch page and details page DOM.
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { EXTENSION_SESSION_CONSENT_REVISION } from "@spark/shared/extension-host";
import {
  TID_CONFIRM_DIALOG_CONFIRM,
  TID_EXTENSION_ENABLE_CONFIRM_DIALOG,
  TID_EXTENSION_GRANT_DIALOG,
  TID_EXTENSION_PERMISSIONS,
  TID_EXTENSION_PERMISSIONS_ACTION,
  TID_EXTENSION_PERMISSIONS_REVOKE,
  TID_SETTINGS_BACK_BUTTON,
  TID_SIDE_PANE_EXTENSION_GRANT,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
} from "#e2e/helpers/desktop-app";
import { resolveE2EStorageRoot } from "#e2e/helpers/e2e-runtime-paths";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import { createExtensionLog, openLauncher } from "#e2e/helpers/extension-host-views";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import {
  capturePluginManualReview,
  clickPluginControl,
  openInstalledPluginSettingsDetail,
  openPluginManagementSettings,
  requirePluginManualReview,
  setPluginPresentation,
  waitForPluginControl,
} from "#e2e/helpers/plugin-management-lifecycle";

const CASE_ID = "PLM-EXT-P3A";
// WDIO runs with packages/desktop as cwd; paths resolve against cwd and stay valid after the spec is promoted and moved.
const FIXTURE_ROOT = resolve(
  process.cwd(),
  "test/e2e/fixtures/fs/plugins/plugin-extension-sessions",
);
const PLUGIN = "e2e-ext-sessions";
const PLUGIN_ID = `${PLUGIN}@inline`;
const NOGRANT_ID = "e2e-ext-sessions-nogrant@inline";
const LATE = "e2e-ext-sessions-late";
const LATE_ID = `${LATE}@inline`;
const PLUGINS = [PLUGIN, "e2e-ext-sessions-nogrant", LATE];
// The marker lets the fixture tell that readSession read this message; it must never appear in the audit files.
const MARKER = "E2E_EXT_SESSIONS";
const PROMPT = `${MARKER}: Reply with exactly "upstream-e2e-ok" and no other text.`;

const evidence: Record<string, unknown> = {};
const screenshots: string[] = [];
const log = createExtensionLog();

function extensionsDataPath(...segments: string[]): string {
  return join(resolveE2EStorageRoot(), "v2", "extensions", ...segments);
}

/** All three plugins go into plugins.dirs; e2e-ext-sessions-late is explicitly disabled and later enabled via the settings page. */
async function seedFixtures(): Promise<void> {
  const target = join(getE2EAppDataPaths().homeDir, "fixtures", "extension-sessions");
  await mkdir(target, { recursive: true });
  for (const name of PLUGINS) {
    await cp(join(FIXTURE_ROOT, name), join(target, name), { recursive: true, force: true });
  }
  const configPath = join(getE2EAppDataPaths().homeDir, ".spark", "cli", "config.json");
  const config = JSON.parse(await readFile(configPath, "utf8").catch(() => "{}")) as Record<
    string,
    unknown
  >;
  const plugins = (config.plugins ?? {}) as Record<string, unknown>;
  await mkdir(join(getE2EAppDataPaths().homeDir, ".spark", "cli"), { recursive: true });
  await writeFile(
    configPath,
    JSON.stringify(
      {
        ...config,
        plugins: {
          ...plugins,
          enabled: true,
          dirs: PLUGINS.map((name) => join(target, name)),
          enabledPlugins: {
            ...((plugins.enabledPlugins ?? {}) as Record<string, boolean>),
            [PLUGIN_ID]: true,
            [NOGRANT_ID]: true,
            [LATE_ID]: false,
          },
        },
      },
      null,
      2,
    ),
  );
}

async function readGrantsFile(): Promise<Record<string, unknown> | null> {
  const text = await readFile(extensionsDataPath("grants.json"), "utf8").catch(() => null);
  return text ? (JSON.parse(text) as Record<string, unknown>) : null;
}

/** Raw text and parsed lines of every audit file in the isolated HOME. */
async function readAudit(): Promise<{ text: string; lines: Array<Record<string, unknown>> }> {
  const dir = extensionsDataPath("audit");
  const names = (await readdir(dir).catch(() => [] as string[])).filter((name) =>
    name.endsWith(".jsonl"),
  );
  let text = "";
  for (const name of names.sort()) text += await readFile(join(dir, name), "utf8");
  return {
    text,
    lines: text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

/** Wait for a matching log line to appear after the `from` line (a language change triggers probing; older probe lines do not count). */
async function waitForLogAfter(
  from: number,
  predicate: (line: string) => boolean,
  message: string,
  timeout = 30000,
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

async function capture(label: string): Promise<void> {
  screenshots.push(await capturePluginManualReview(CASE_ID, label));
}

/**
 * Open the right panel's launch page and confirm it is truly visible: after a narrow window or a theme change the panel may collapse while keeping its DOM,
 * so judge by "visible", not by "exists" (same as PLM-EXT-2A).
 */
async function openVisibleLauncher(): Promise<void> {
  await openLauncher();
  await browser.waitUntil(
    async () => {
      if (await $('[data-side-pane-open-tab-item="browser"]').isDisplayed()) return true;
      // Shares the real workspace shortcut with the product's ⌥⌘B.
      await browser.execute(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "b",
            code: "KeyB",
            altKey: true,
            metaKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      return false;
    },
    { timeout: 15000, interval: 1000, timeoutMsg: "side pane launcher should be visible" },
  );
}

function grantRowSelector(pluginId: string): string {
  return `[data-testid="${TID_SIDE_PANE_EXTENSION_GRANT}"][data-side-pane-open-tab-item="extension-grant:${pluginId}"]`;
}

/** Text of the launch page's 「需要授权」 ("Authorization required") row (`extension-grant:<pluginId>`); null when the row is absent. */
async function readGrantRow(pluginId: string): Promise<string | null> {
  return browser.execute((selector) => {
    const row = document.querySelector<HTMLElement>(selector);
    return row ? (row.textContent ?? "") : null;
  }, grantRowSelector(pluginId));
}

/** Once the row is visible (panel expanded), scroll it into the middle for screenshots and clicks. */
async function waitForVisibleGrantRow(pluginId: string, message: string): Promise<void> {
  await openVisibleLauncher();
  await browser.waitUntil(async () => $(grantRowSelector(pluginId)).isDisplayed(), {
    timeout: 30000,
    interval: 300,
    timeoutMsg: message,
  });
  await browser.execute((selector) => {
    document.querySelector(selector)?.scrollIntoView({ block: "center" });
  }, grantRowSelector(pluginId));
}

async function clickGrantRow(pluginId: string): Promise<void> {
  const clicked = await browser.execute(
    (rowTestId, id) => {
      const row = document.querySelector<HTMLElement>(
        `[data-testid="${rowTestId}"][data-side-pane-open-tab-item="extension-grant:${id}"]`,
      );
      row?.scrollIntoView({ block: "center" });
      row?.click();
      return Boolean(row);
    },
    TID_SIDE_PANE_EXTENSION_GRANT,
    pluginId,
  );
  if (!clicked) throw new Error(`the launcher has no grant row for ${pluginId}`);
}

/** The ConfirmDialog's content layer (by testId): title and body. */
async function readDialog(dialogTestId: string): Promise<string | null> {
  return browser.execute((id) => {
    const dialog = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return dialog ? (dialog.innerText ?? "") : null;
  }, dialogTestId);
}

async function waitForDialog(dialogTestId: string, message: string): Promise<string> {
  let text: string | null = null;
  await browser.waitUntil(
    async () => {
      text = await readDialog(dialogTestId);
      return Boolean(text);
    },
    { timeout: 15000, interval: 200, timeoutMsg: message },
  );
  return text!;
}

async function confirmDialog(dialogTestId: string): Promise<void> {
  await browser.execute(
    (id, confirmTestId) => {
      document
        .querySelector<HTMLElement>(`[data-testid="${id}"] [data-testid="${confirmTestId}"]`)
        ?.click();
    },
    dialogTestId,
    TID_CONFIRM_DIALOG_CONFIRM,
  );
  await browser.waitUntil(async () => (await readDialog(dialogTestId)) === null, {
    timeout: 15000,
    timeoutMsg: `${dialogTestId} should close after confirming`,
  });
}

/** Close the ConfirmDialog with Esc (equivalent to cancel). */
async function dismissDialog(dialogTestId: string): Promise<void> {
  await browser.keys("Escape");
  await browser.waitUntil(async () => (await readDialog(dialogTestId)) === null, {
    timeout: 15000,
    timeoutMsg: `${dialogTestId} should close on Escape`,
  });
}

/** State of the plugin's enable switch in the settings page plugin list (the Radix Switch's aria-checked). */
async function readSwitchChecked(pluginId: string): Promise<boolean | null> {
  return browser.execute((id) => {
    const element = document.querySelector<HTMLElement>(
      `[data-testid="plugin-settings-enabled-switch"][data-plugin-id="${id}"]`,
    );
    return element ? element.getAttribute("aria-checked") === "true" : null;
  }, pluginId);
}

interface PermissionsUi {
  status: string | null;
  text: string;
  actions: Array<{ capability: string; grant: string }>;
}

async function readPermissions(pluginId: string): Promise<PermissionsUi | null> {
  return browser.execute(
    (sectionTestId, actionTestId, id) => {
      const section = document.querySelector<HTMLElement>(
        `[data-testid="${sectionTestId}"][data-plugin-id="${id}"]`,
      );
      if (!section) return null;
      return {
        status: section.dataset.grantStatus ?? null,
        text: section.innerText ?? "",
        actions: Array.from(
          section.querySelectorAll<HTMLElement>(`[data-testid="${actionTestId}"]`),
        ).map((row) => ({
          capability: row.dataset.capability ?? "",
          grant: row.dataset.grant ?? "",
        })),
      };
    },
    TID_EXTENSION_PERMISSIONS,
    TID_EXTENSION_PERMISSIONS_ACTION,
    pluginId,
  );
}

async function waitForPermissions(
  pluginId: string,
  predicate: (ui: PermissionsUi) => boolean,
  message: string,
): Promise<PermissionsUi> {
  let latest: PermissionsUi | null = null;
  try {
    await browser.waitUntil(
      async () => {
        latest = await readPermissions(pluginId);
        return Boolean(latest && predicate(latest));
      },
      { timeout: 30000, interval: 300 },
    );
  } catch {
    // On failure, attach the last reading (timeoutMsg is evaluated before the wait starts and cannot capture the final reading).
    throw new Error(`${message}: ${JSON.stringify(latest)}`);
  }
  return latest!;
}

describe("PLM-EXT-P3A 扩展的会话读权限、授权与审计", () => {
  after(async () => {
    evidence.screenshots = screenshots;
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR ?? process.cwd(), "plm-ext-p3a-evidence.json"),
      JSON.stringify(evidence, null, 2),
    ).catch(() => undefined);
    await clearAppData();
  });

  it("未授权报 not-granted，授权后能读会话，撤销后又报 not-granted；审计不含内容；启用确认", async function () {
    this.timeout(600000);
    requirePluginManualReview();
    expect(process.env.E2E_PROVIDER_CAPTURE_MODE).toBe("replay");
    await seedFixtures();
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: () => log.mark(),
    });
    await prepareV4ConversationE2E();
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // (a) Not granted: the extension activates as usual, the session capability reports not-granted; an extension whose manifest declares no level reports not-declared.
    evidence.notGranted = await log.waitFor(
      (line) =>
        line.includes(`E2E_SESSIONS_LIST plugin=${PLUGIN_ID} reason=activate`) &&
        line.includes("error="),
      "the sessions extension should probe on activation",
      60000,
    );
    expect(String(evidence.notGranted)).toContain("error=not-granted");
    evidence.notDeclared = await log.waitFor(
      (line) => line.includes(`E2E_SESSIONS_NOGRANT plugin=${NOGRANT_ID}`),
      "the extension without grants should probe on activation",
      60000,
    );
    expect(String(evidence.notDeclared)).toContain("error=not-declared");
    expect(await readGrantsFile()).toBeNull();

    // (b) The launch page's "Extensions" section shows 「需要授权」 ("Authorization required"); plugins that declare no level do not show it.
    await waitForVisibleGrantRow(PLUGIN_ID, "the launcher should show the needs-consent row");
    evidence.grantRow = await readGrantRow(PLUGIN_ID);
    expect(String(evidence.grantRow)).toContain("需要授权");
    expect(String(evidence.grantRow)).toContain("读取会话");
    expect(await readGrantRow(NOGRANT_ID)).toBeNull();
    for (const [locale, theme] of [
      ["zh-CN", "zai-light"],
      ["zh-CN", "zai-dark"],
      ["en-US", "zai-light"],
      ["en-US", "zai-dark"],
    ] as const) {
      await setPluginPresentation({ locale, theme, width: 1400, height: 900 });
      await waitForVisibleGrantRow(
        PLUGIN_ID,
        "the needs-consent row should stay after switching presentation",
      );
      await capture(`launcher-needs-consent-${locale}-${theme}`);
    }
    evidence.grantRowEnglish = await readGrantRow(PLUGIN_ID);
    expect(String(evidence.grantRowEnglish)).toContain("Needs permission");

    // (c) Grant dialog (spec wording) → grant: grants.json gains a record and the launch page row disappears.
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    await waitForVisibleGrantRow(
      PLUGIN_ID,
      "the needs-consent row should be visible before granting",
    );
    await clickGrantRow(PLUGIN_ID);
    evidence.grantDialog = await waitForDialog(
      TID_EXTENSION_GRANT_DIALOG,
      "the grant row should open the consent dialog",
    );
    expect(String(evidence.grantDialog)).toContain(`允许「${PLUGIN}」读取会话？`);
    expect(String(evidence.grantDialog)).toContain(
      "扩展代码与其他扩展在同一个进程运行，彼此没有隔离。",
    );
    expect(String(evidence.grantDialog)).toContain("插件发起的操作会标出来源，并写入审计日志。");
    await capture("grant-dialog-zh-CN-zai-light");
    // Cancel (Esc) does not grant: no record, the row stays. The dialog copy is generated in the language active when opened, so reopen it for the screenshot after switching languages.
    await dismissDialog(TID_EXTENSION_GRANT_DIALOG);
    expect(await readGrantsFile()).toBeNull();
    await setPluginPresentation({ locale: "en-US", theme: "zai-dark", width: 1400, height: 900 });
    await waitForVisibleGrantRow(PLUGIN_ID, "the needs-consent row should stay after cancelling");
    await clickGrantRow(PLUGIN_ID);
    evidence.grantDialogEnglish = await waitForDialog(
      TID_EXTENSION_GRANT_DIALOG,
      "the grant row should open the consent dialog again",
    );
    expect(String(evidence.grantDialogEnglish)).toContain(`Allow “${PLUGIN}” to read sessions?`);
    await capture("grant-dialog-en-US-zai-dark");
    await confirmDialog(TID_EXTENSION_GRANT_DIALOG);
    await browser.waitUntil(
      async () => {
        const plugins = ((await readGrantsFile())?.plugins ?? {}) as Record<string, unknown>;
        return Boolean(plugins[PLUGIN_ID]);
      },
      { timeout: 15000, timeoutMsg: "grants.json should record the grant" },
    );
    const grantsFile = await readGrantsFile();
    evidence.grantsFile = grantsFile;
    expect(grantsFile).toMatchObject({
      version: 1,
      plugins: {
        [PLUGIN_ID]: {
          grants: ["sessions.read"],
          consentedVersion: "1.0.0",
          consentRevision: EXTENSION_SESSION_CONSENT_REVISION,
        },
      },
    });
    await browser.waitUntil(async () => (await readGrantRow(PLUGIN_ID)) === null, {
      timeout: 15000,
      timeoutMsg: "the needs-consent row should disappear after granting",
    });
    evidence.grantLog = await log.waitFor(
      (line) => line.includes(`extension grants granted plugin=${PLUGIN_ID} tiers=sessions.read`),
      "the Window Host should log the grant",
    );

    // (d) Send a replay message to build the formal session; a language change triggers probing: listSessions has the session and readSession reads its messages.
    // Switch back to Chinese first, so env.onDidChange fires when switching to English later.
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    await sendV4Prompt(PROMPT);
    const session = await waitForV4Pane(
      (snapshot) => Boolean(snapshot.sessionId && snapshot.sessionId !== "draft"),
      "the draft should become a session after the first send",
      60000,
    );
    const sessionId = session.sessionId ?? "";
    evidence.sessionId = sessionId;
    // The recorded reply is deepseek-e2e-ok (upstream-provider-basic in provider-basic.json).
    await waitForV4AssistantMessageContaining("deepseek-e2e-ok");
    const beforeEnglish = (await log.lines()).length;
    await setPluginPresentation({ locale: "en-US", theme: "zai-light", width: 1400, height: 900 });
    evidence.grantedList = await waitForLogAfter(
      beforeEnglish,
      (line) =>
        line.includes(`E2E_SESSIONS_LIST plugin=${PLUGIN_ID} reason=locale-en-US`) &&
        line.includes(" ok "),
      "listSessions should succeed after granting",
    );
    expect(String(evidence.grantedList)).toContain(sessionId);
    evidence.grantedRead = await waitForLogAfter(
      beforeEnglish,
      (line) =>
        line.includes(`E2E_SESSIONS_READ plugin=${PLUGIN_ID} reason=locale-en-US id=${sessionId}`),
      "readSession should return the session messages",
    );
    expect(String(evidence.grantedRead)).toContain("view=messages");
    expect(String(evidence.grantedRead)).toContain("roles=assistant,user");
    expect(String(evidence.grantedRead)).toContain("marker=true");

    // (e) Another extension already holds the session permission: enabling another extension with code on the settings page needs confirmation first; after confirming, it activates.
    await openPluginManagementSettings();
    await waitForPluginControl("plugin-settings-enabled-switch", { pluginId: LATE_ID }, 30000);
    await clickPluginControl("plugin-settings-enabled-switch", { pluginId: LATE_ID });
    evidence.enableDialog = await waitForDialog(
      TID_EXTENSION_ENABLE_CONFIRM_DIALOG,
      "enabling a code extension while grants are held should ask for confirmation",
    );
    // The title uses the plugin display name from the settings page (E2e Ext Sessions Late); the holder uses the plugin name from the static table.
    expect(String(evidence.enableDialog)).toMatch(/^Enable “.+”\?/u);
    expect(String(evidence.enableDialog)).toContain("its code can use these permissions too");
    expect(String(evidence.enableDialog)).toContain(`“${PLUGIN}” (Read sessions)`);
    await capture("enable-confirm-en-US-zai-light");
    // Cancel (Esc) does not enable: the switch stays off and the extension does not activate. Switch languages again and reopen to confirm.
    await dismissDialog(TID_EXTENSION_ENABLE_CONFIRM_DIALOG);
    expect(await readSwitchChecked(LATE_ID)).toBe(false);
    expect((await log.lines()).some((line) => line.includes("E2E_SESSIONS_LATE_ACTIVATED"))).toBe(
      false,
    );
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-dark", width: 1400, height: 900 });
    await clickPluginControl("plugin-settings-enabled-switch", { pluginId: LATE_ID });
    evidence.enableDialogChinese = await waitForDialog(
      TID_EXTENSION_ENABLE_CONFIRM_DIALOG,
      "enabling again should ask for confirmation again",
    );
    expect(String(evidence.enableDialogChinese)).toContain(`「${PLUGIN}」（读取会话）`);
    await capture("enable-confirm-zh-CN-zai-dark");
    await confirmDialog(TID_EXTENSION_ENABLE_CONFIRM_DIALOG);
    evidence.lateActivated = await log.waitFor(
      (line) => line.includes(`E2E_SESSIONS_LATE_ACTIVATED plugin=${LATE_ID}`),
      "the late extension should activate after confirming",
      60000,
    );

    // (f) The plugin details page's "Permissions" section: granted, with a grant row under recent actions; after revocation it returns to needing authorization.
    await openInstalledPluginSettingsDetail(PLUGIN_ID);
    const granted = await waitForPermissions(
      PLUGIN_ID,
      (ui) => ui.status === "granted" && ui.actions.some((a) => a.capability === "grants.grant"),
      "the permissions section should show the grant",
    );
    evidence.permissionsGranted = granted;
    await capture("permissions-granted-zh-CN-zai-dark");
    await setPluginPresentation({ locale: "en-US", theme: "zai-light", width: 1400, height: 900 });
    await capture("permissions-granted-en-US-zai-light");
    await clickPluginControl(TID_EXTENSION_PERMISSIONS_REVOKE, { pluginId: PLUGIN_ID });
    const revoked = await waitForPermissions(
      PLUGIN_ID,
      (ui) =>
        ui.status === "needs-consent" && ui.actions.some((a) => a.capability === "grants.revoke"),
      "the permissions section should show the revoke",
    );
    evidence.permissionsRevoked = revoked;
    expect(revoked.actions.slice(0, 2)).toEqual([
      { capability: "grants.revoke", grant: "sessions.read" },
      { capability: "grants.grant", grant: "sessions.read" },
    ]);
    await capture("permissions-revoked-en-US-zai-light");
    const grantsAfterRevoke = await readGrantsFile();
    evidence.grantsAfterRevoke = grantsAfterRevoke;
    expect(
      Object.keys((grantsAfterRevoke?.plugins ?? {}) as Record<string, unknown>),
    ).not.toContain(PLUGIN_ID);

    // (g) After revocation: switch languages to probe again, and it reports not-granted once more.
    const beforeChinese = (await log.lines()).length;
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    evidence.revokedList = await waitForLogAfter(
      beforeChinese,
      (line) => line.includes(`E2E_SESSIONS_LIST plugin=${PLUGIN_ID} reason=locale-zh-CN`),
      "the probe should run after revoking",
    );
    expect(String(evidence.revokedList)).toContain("error=not-granted");

    // (h) The launch page shows 「需要授权」 ("Authorization required") again.
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
      timeout: 15000,
      timeoutMsg: "settings back button should be visible",
    });
    await waitForVisibleGrantRow(
      PLUGIN_ID,
      "the launcher should show the needs-consent row again after revoking",
    );
    await capture("launcher-needs-consent-again-zh-CN-zai-light");

    // (i) Audit files: one row each for grant and revoke, fields carry only the identifier and result, no prompt, marker or body.
    const audit = await readAudit();
    evidence.auditLines = audit.lines;
    const own = audit.lines.filter((line) => line.pluginId === PLUGIN_ID);
    expect(own.map((line) => line.capability)).toEqual(["grants.grant", "grants.revoke"]);
    for (const line of own) {
      expect(line).toMatchObject({ v: 1, grant: "sessions.read", outcome: "ok" });
      expect(typeof line.ts).toBe("number");
    }
    expect(audit.text).not.toContain(MARKER);
    expect(audit.text).not.toContain("upstream-e2e-ok");
    expect(audit.text).not.toContain("deepseek-e2e-ok");
    expect(audit.text).not.toContain(getE2EAppDataPaths().homeDir);
  });
});
