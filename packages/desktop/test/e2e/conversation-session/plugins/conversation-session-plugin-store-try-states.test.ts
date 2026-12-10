import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import { clearAppData, setInputValueByTestIdDom } from "#e2e/helpers/desktop-app";
import {
  ELECTRON_WINDOW_RECORDING_CAPTURE_MODE,
  isElectronRecordingEncoderAvailable,
  startElectronWindowRecording,
} from "#e2e/helpers/electron-window-recorder";
import {
  getV4ComposerText,
  waitForV4MentionOptionPrefix,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import {
  PLUGIN_LIFECYCLE_EXAMPLE_PROMPT,
  PLUGIN_LIFECYCLE_ID,
  PLUGIN_LIFECYCLE_MARKETPLACE_ID,
  capturePluginManualReview,
  clickPluginControl,
  createPluginLifecycleFixture,
  openPluginCard,
  openPluginSettings,
  pluginStoragePath,
  requirePluginManualReview,
  getPluginList,
  waitUntilPluginList,
  waitForPluginControl,
} from "#e2e/helpers/plugin-management-lifecycle";

const CASE_TIMEOUT_MS = 300_000;
const CASE_ID = "PLG12-TRY-STATES";
const ARTIFACT_DIR = join(
  process.cwd(),
  ".e2e-artifacts",
  "plugin-management",
  CASE_ID.toLowerCase(),
);
const VIDEO_PATH = join(ARTIFACT_DIR, "plugin-store-try-states.webm");
const VIDEO_MANIFEST_PATH = join(ARTIFACT_DIR, "plugin-store-try-states.recording.json");

describe("PLG12 Plugin 商店试用状态视觉验收", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("覆盖未安装、enabled、disabled 与保留的 @ Plugin 候选面板", async function () {
    this.timeout(CASE_TIMEOUT_MS);
    requirePluginManualReview();

    const fixture = await createPluginLifecycleFixture("1.0.0");
    await seedLifecycleMarketplaceCache(fixture.marketplaceRoot);
    await openPluginSettings();
    await clickPluginControl("plugin-store-segment-personal");
    await openPluginCard(PLUGIN_LIFECYCLE_ID);
    await waitForPluginControl("plugin-store-example-prompt", {
      pluginId: PLUGIN_LIFECYCLE_ID,
    });

    // Reason for the fix: the screen recording is only visual review evidence, and when the runner lacks ffmpeg the stop() encoding reports spawn ENOENT,
    // recording an evidence channel failure as a behavior failure. When the encoder is unavailable skip the recording, with behavior assertions and screenshots unchanged.
    const recording = (await isElectronRecordingEncoderAvailable())
      ? await startElectronWindowRecording({
          frameIntervalMs: 250,
          outputPath: VIDEO_PATH,
          preRollDurationMs: 500,
        })
      : null;
    if (!recording) {
      console.warn(`[${CASE_ID}] ffmpeg unavailable; skip window recording evidence`);
    }

    try {
      await capturePluginManualReview(CASE_ID, "01-uninstalled-detail");

      // Not installed: clicking the example prompt only installs and stays on the detail page, and must not create a conversation draft early.
      await clickPluginControl("plugin-store-example-prompt", {
        pluginId: PLUGIN_LIFECYCLE_ID,
      });
      await waitForPluginControl(
        "plugin-store-item-menu",
        { pluginId: PLUGIN_LIFECYCLE_ID },
        120_000,
      );
      expect(await isPluginSettingsVisible()).toBe(true);
      await waitForEnabledState(true);
      await capturePluginManualReview(CASE_ID, "02-installed-stays-detail");

      // enabled: only clicking again enters the standard new draft; canonical + prompt is only prefilled, not sent.
      await clickPluginControl("plugin-store-example-prompt", {
        pluginId: PLUGIN_LIFECYCLE_ID,
      });
      await expectTryDraft("enabled");
      await capturePluginManualReview(CASE_ID, "03-enabled-try-draft");
      expect(await countCapturedRequestsContaining(PLUGIN_LIFECYCLE_EXAMPLE_PROMPT)).toBe(0);

      // disabled: still allows generating a same-shaped draft; disabled_in_session is judged by the Agent only on real sending.
      await openPluginSettings();
      await clickPluginControl("plugin-store-segment-personal");
      await openPluginCard(PLUGIN_LIFECYCLE_ID);
      // Enable/disable on the detail page has entered the real menu, and the old standalone switch remains only on the management page.
      await clickPluginControl("plugin-store-item-menu", { pluginId: PLUGIN_LIFECYCLE_ID });
      await clickPluginControl("plugin-store-menu-enabled", { pluginId: PLUGIN_LIFECYCLE_ID });
      await waitForEnabledSwitchState(false);
      await capturePluginManualReview(CASE_ID, "04-disabled-detail");
      await clickPluginControl("plugin-store-example-prompt", {
        pluginId: PLUGIN_LIFECYCLE_ID,
      });
      await expectTryDraft("disabled");
      await capturePluginManualReview(CASE_ID, "05-disabled-try-draft");
      expect(await countCapturedRequestsContaining(PLUGIN_LIFECYCLE_EXAMPLE_PROMPT)).toBe(0);

      // The trial entry must not replace or close the old capability: after returning to the composer the @ Plugin candidates can still be opened.
      await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "@", {
        timeout: 15_000,
        timeoutMsg: "PLG12 visual review could not edit the v4 composer",
      });
      const optionId = await waitForV4MentionOptionPrefix("plugin:", 30_000);
      expect(optionId.startsWith("plugin:")).toBe(true);
      await capturePluginManualReview(CASE_ID, "06-at-plugin-picker-retained");
    } finally {
      // Do not return inside finally: it would swallow assertion errors from try.
      if (recording) {
        const recordingResult = await recording.stop({
          tailDurationMs: 1_000,
          timeoutMs: 60_000,
        });
        expect(recordingResult.captureMode).toBe(ELECTRON_WINDOW_RECORDING_CAPTURE_MODE);
        expect(recordingResult.frameCount).toBeGreaterThan(1);
        expect(recordingResult.captureError).toBeUndefined();
        await writeFile(
          VIDEO_MANIFEST_PATH,
          `${JSON.stringify(
            {
              caseId: CASE_ID,
              frameCount: recordingResult.frameCount,
              states: [
                "uninstalled-install-only",
                "installed-enabled-canonical-draft",
                "installed-disabled-canonical-draft",
                "composer-at-plugin-picker-retained",
              ],
              video_capture_mode: recordingResult.captureMode,
              videoPath: recordingResult.videoPath,
            },
            null,
            2,
          )}\n`,
          "utf-8",
        );
      }
    }
  });
});

async function expectTryDraft(pluginState: "enabled" | "disabled"): Promise<void> {
  await waitForV4Pane(
    (state) => state.sessionId === "draft" && !state.canStop,
    `Plugin Store try did not enter an idle draft for ${pluginState} Plugin`,
    30_000,
  );
  await browser.waitUntil(
    async () => {
      const composerText = (await getV4ComposerText()) ?? "";
      return (
        composerText.includes(`plugin://${PLUGIN_LIFECYCLE_ID}`) &&
        composerText.endsWith(` ${PLUGIN_LIFECYCLE_EXAMPLE_PROMPT}`)
      );
    },
    {
      timeout: 30_000,
      timeoutMsg: `Plugin Store try did not prefill canonical Plugin reference and prompt for ${pluginState} Plugin`,
    },
  );
}

async function isPluginSettingsVisible(): Promise<boolean> {
  return browser.execute(() =>
    Boolean(document.querySelector('[data-testid="plugin-store-root"]')),
  );
}

async function seedLifecycleMarketplaceCache(marketplaceRoot: string): Promise<void> {
  const managedMarketplaceRoot = pluginStoragePath("marketplaces", PLUGIN_LIFECYCLE_MARKETPLACE_ID);
  await mkdir(dirname(managedMarketplaceRoot), { recursive: true });
  await cp(marketplaceRoot, managedMarketplaceRoot, {
    force: true,
    recursive: true,
  });
  // The plugin runtime reads the marketplace.json of the managed cache root directory; the fixture's original directory uses
  // the Claude marketplace .claude-plugin/marketplace.json layout, and copying the directory directly would make
  // the known record exist while the store cannot load the manifest, so the runtime cache shape is filled in here.
  await writeFile(
    join(managedMarketplaceRoot, "marketplace.json"),
    await readFile(join(marketplaceRoot, ".claude-plugin", "marketplace.json"), "utf-8"),
    "utf-8",
  );
  await writeFile(
    pluginStoragePath("known_marketplaces.json"),
    `${JSON.stringify(
      {
        version: 1,
        marketplaces: [
          // On first entry Settings refreshes the two official marketplaces on demand; without a preset success time, the Claude
          // marketplace git clone would hold the plugin protocol serial lock for 90 seconds, making the local fixture's
          // install/enable operations look stuck. This isolated HOME only needs to declare refreshed, and PLG12 does not verify the public network catalog.
          {
            addedAt: "2026-07-31T00:00:00.000Z",
            description: "Deterministic offline Forge marketplace marker",
            id: "spark-plugins-official",
            lastUpdated: "2099-01-01T00:00:00.000Z",
            name: "spark-plugins-official",
            pluginCount: 1,
            source: {
              source: "url",
              url: "https://cdn-forge.z.ai/forge/official-plugin/marketplace.json",
            },
          },
          {
            addedAt: "2026-07-31T00:00:00.000Z",
            description: "Deterministic offline Claude marketplace marker",
            id: "claude-plugins-official",
            lastUpdated: "2099-01-01T00:00:00.000Z",
            name: "claude-plugins-official",
            pluginCount: 1,
            source: {
              repo: "anthropics/claude-plugins-official",
              source: "github",
            },
          },
          {
            addedAt: "2026-07-31T00:00:00.000Z",
            description: "Deterministic PLG12 visual review marketplace",
            id: PLUGIN_LIFECYCLE_MARKETPLACE_ID,
            name: PLUGIN_LIFECYCLE_MARKETPLACE_ID,
            pluginCount: 8,
            source: {
              path: marketplaceRoot,
              source: "directory",
            },
          },
        ],
      },
      null,
      2,
    )}\n`,
    "utf-8",
  );
}

async function waitForEnabledState(enabled: boolean): Promise<void> {
  await waitUntilPluginList(
    (list) =>
      list.plugins.some(
        (plugin) => plugin.id === PLUGIN_LIFECYCLE_ID && plugin.enabled === enabled,
      ),
    `Plugin enabled state did not become ${enabled}`,
  );
}

async function waitForEnabledSwitchState(enabled: boolean): Promise<void> {
  // The trial entry creates an unclassified draft, and marketplace enable/disable writes to the current workspace; the initial project's override value must no longer be queried.
  // When the store replaces the main area the workspace badge is not mounted; read the current Tab's read-only identity.
  const workspacePath = await browser.execute(
    () =>
      (
        window as Window & {
          __forgeTabStoreE2E?: { getState(): { activeWorkspacePath?: string | null } };
        }
      ).__forgeTabStoreE2E?.getState().activeWorkspacePath,
  );
  if (!workspacePath) throw new Error("Plugin 试用没有当前 workspace");
  await browser.waitUntil(
    async () =>
      (await getPluginList(workspacePath)).plugins.some(
        (plugin) => plugin.id === PLUGIN_LIFECYCLE_ID && plugin.enabled === enabled,
      ),
    {
      timeout: 30000,
      timeoutMsg: `Plugin enabled state did not become ${enabled} in ${workspacePath}`,
    },
  );
}

async function countCapturedRequestsContaining(marker: string): Promise<number> {
  const capturePath = process.env.E2E_PROVIDER_CAPTURE_PATH?.trim();
  if (!capturePath) return 0;
  try {
    const artifact = JSON.parse(await readFile(capturePath, "utf-8")) as {
      records?: Array<{ requestJson?: unknown }>;
    };
    return (artifact.records ?? []).filter((record) =>
      JSON.stringify(record.requestJson).includes(marker),
    ).length;
  } catch {
    return 0;
  }
}
