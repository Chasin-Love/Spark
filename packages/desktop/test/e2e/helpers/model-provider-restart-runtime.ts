import { NodePersonalProviderConfigRepository } from "@spark/provider-node";
import { getE2EAppDataPaths, waitForWorkspaceApp } from "./desktop-app.js";
import { reloadElectronSessionSafely } from "./e2e-electron-reload.js";
import { flushElectronStorageData } from "./e2e-electron-storage.js";
import { skipOccupationOnboardingIfPresent } from "./occupation-onboarding.js";

const paths = getE2EAppDataPaths();
const MODEL_SELECTION_RECENT_KEY_PREFIX = "spark-composer-recent:v2:";
let retainedRestartUserDataDir: string | null = null;

export interface ModelProviderRestartOptions {
  afterElectronProcessExit?: () => Promise<void> | void;
}

export async function seedTurboAgentStartupModel(providerId: string, modelId: string) {
  // The default selection shares the same Personal file with Providers, so the seed must preserve existing model config.
  const repository = new NodePersonalProviderConfigRepository({
    filePath: paths.configFile,
    pollingIntervalMs: false,
  });
  try {
    await repository.update((current) => ({
      ...current,
      defaultModelSelection: { providerId, modelId },
    }));
  } finally {
    repository.dispose();
  }
}

export async function restartIntoWorkspacePreservingProfile(
  workspacePath: string,
  options: ModelProviderRestartOptions = {},
) {
  const isFirstRestart = retainedRestartUserDataDir === null;
  if (isFirstRestart) {
    retainedRestartUserDataDir = (await browser.electron.execute((electron) =>
      electron.app.getPath("userData"),
    )) as string;
  }
  const requestedCapabilities = browser.requestedCapabilities as WebdriverIO.Capabilities & {
    "goog:chromeOptions"?: { args?: string[] };
  };
  const chromeOptions = requestedCapabilities["goog:chromeOptions"] ?? {};
  requestedCapabilities["goog:chromeOptions"] = {
    ...chromeOptions,
    args: [
      ...(chromeOptions.args ?? []).filter((arg) => !arg.startsWith("--user-data-dir=")),
      `--user-data-dir=${retainedRestartUserDataDir}`,
    ],
  };

  // Bug root cause: the old implementation flushed only on the first restart; the second and third relied on a fixed pause, and process exit could come
  // before Chromium DOMStorage's async flush, so the next case would restore the previous thoughtLevel.
  // The reload helper already rebuilds and probes the Electron service bridge after each new session, so every
  // exit builds a real persistence barrier through the current bridge; machine-load-dependent sleeps can no longer substitute.
  await flushElectronStorageData(browser);
  await reloadElectronSessionSafely(browser, {
    afterElectronProcessExit: options.afterElectronProcessExit,
  });
  // An isolated account's first login shows the career onboarding, which must be completed through the real UI before waiting for the workspace to be ready.
  await skipOccupationOnboardingIfPresent();
  // Bug root cause: a Puppeteer targetId is not guaranteed to also be a ChromeDriver window handle,
  // and a direct switchToWindow(targetId) in long batches breaks the CDP bridge. Reuse the shared helper's
  // BrowserWindow URL + handle/target intersection switching, keeping the same contract as the WDIO preflight.
  // Virtual project startup restores only the active directory and must not wait for an unrelated default workspace first.
  await waitForWorkspaceApp(workspacePath, 60000);
}

export async function restartIntoWorkspaceRestoringPreferences(
  workspacePath: string,
  options: ModelProviderRestartOptions = {},
) {
  const persistedModelPreferences = await browser.execute(
    (modelSelectionRecentKeyPrefix) =>
      Object.fromEntries(
        Object.entries(window.localStorage).filter(
          ([key]) =>
            key.startsWith("forge-last-agent-") ||
            // The old helper missed the project Recent and navigation mappings, so the seeded value no longer belonged to the current scope after restart.
            key.startsWith(modelSelectionRecentKeyPrefix) ||
            key.startsWith("spark-composer-workspace-scope:v1:"),
        ),
      ),
    MODEL_SELECTION_RECENT_KEY_PREFIX,
  );
  // Bug root cause: if the SQLite/provider fixture writes while the old Host/Agent is alive, it gets overwritten by
  // late persistence during the exit stage. Only caller writes go inside reload's process-exit barrier, no pause-based timing guesses.
  await reloadElectronSessionSafely(browser, {
    afterElectronProcessExit: options.afterElectronProcessExit,
  });
  await waitForWorkspaceApp(workspacePath, 60000);
  await browser.execute((preferences) => {
    for (const [key, value] of Object.entries(preferences)) {
      window.localStorage.setItem(key, value);
    }
    window.location.reload();
  }, persistedModelPreferences);
  // The generic fallback case needs to restore the "pending-decision preference" after the new renderer starts, and must not write an invalid model
  // ahead as the Agent startup model. They verify only preference fallback, not the first deferred session.
  await waitForWorkspaceApp(workspacePath, 60000);
}
