// DMM-10: a new draft on mobile remote control migrates independently; for the spec see docs/chat/draft-model-migration.md.
// The phone reads ClientConfig through an attachment (the channel released this time, also covering CCF-12), and the migration marker and bubble
// records live in the phone browser's own localStorage, with scope mobile:<device>, independent of the desktop.
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import {
  TID_CHAT_MODEL_GUIDE,
  TID_CHAT_MODEL_SELECT_TRIGGER,
  TID_V4_COMPOSER,
} from "@spark/shared/test-ids";
import { encodeCustomModelValue } from "@spark/shared";
import {
  clearAppData,
  DEFAULT_WORKSPACE,
  pinE2ELocale,
  seedSettings,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { e2eMobileBrowserLaunchOptions } from "#e2e/helpers/e2e-mobile-browser-executable";
import { openMobilePairingPage, seedMobileFixtureLogin } from "#e2e/helpers/mobile-pairing";
import { seedReplayProvider } from "#e2e/helpers/model-provider-restart";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";

const CASE_MARKER = "DMM-10";
// Same as the default ID when the user creates from the official template; ownership is determined by templateId.
const OFFICIAL_PROVIDER_ID = "bigmodel-standard-api";
// Use a neutral name for the model: the test is exported with the open source, and no real unreleased or migration plan may appear.
const SOURCE_MODEL = "e2e-dmm-model-a";
const TARGET_MODEL = "e2e-dmm-model-b";
// Longer Chinese copy: on a 390-wide phone it must wrap, to verify the bubble does not exceed the input box and keeps a gap from the screen edge.
const NOTICE_ZH_CN =
  "E2E 手机文案：新建任务的默认模型已按服务端规则切换为 e2e-dmm-model-b，可在模型菜单中改回原来的模型。";
const NOTICE_KEY = "spark-draft-model-migration-notice:v1";
const PROJECT_SELECTOR = '[data-testid="project-section"]';

type MobileWindow = Window & {
  __forgeTabStoreE2E?: { getState(): { activeWorkspacePath: string | null } };
  __forgeSessionStoreE2E?: {
    getState(): {
      getWorkspaceState(path: string): { draftProjectId?: string | null };
    };
  };
  __dmm10RestoreClipboard?: () => void;
};

/** The phone fixture's relay is also the control plane; rules are delivered through its client/configs, and the endpoint must not be changed separately, which would break pairing authentication. */
async function setRelayClientConfigs(configs: Record<string, unknown>) {
  const relayUrl = process.env.SPARK_E2E_REMOTE_AUTH_GATE_URL?.trim();
  if (!relayUrl) throw new Error("手机 relay 夹具未启动，无法下发 client/configs");
  const response = await fetch(new URL("/__e2e/client-configs", relayUrl), {
    body: JSON.stringify({ configs }),
    headers: { "content-type": "application/json" },
    method: "POST",
    signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok) throw new Error(`下发 client/configs 失败：status=${response.status}`);
}

describe("草稿模型迁移：手机远控", () => {
  after(async () => {
    await setRelayClientConfigs({}).catch(() => {});
    await clearAppData();
  });

  it("DMM-10：手机作用域独立迁移并弹一次气泡，经 attachment 读取规则", async () => {
    // The Host caches client/configs by the refresh interval; the rules must be in place before the app first reads them.
    await setRelayClientConfigs({
      draftModelMigration: {
        revision: 1,
        targetModelId: TARGET_MODEL,
        sourceModelIds: [SOURCE_MODEL],
        notice: { "zh-CN": NOTICE_ZH_CN },
      },
    });
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 45_000);
    // A restart that keeps the profile also keeps the renderer's language preference, so first sync it to Chinese, to avoid it writing back the system language.
    await pinE2ELocale("zh-CN");
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: async () => {
        // The phone app reads the desktop language first; the browser locale=zh-CN must not override the English desktop setting.
        // Persist before cold start, to avoid the async persistence of a language switch while running racing with the phone reading settings.
        await seedSettings({ locale: "zh-CN", localePreference: "zh-CN" });
        await seedReplayProvider({
          id: OFFICIAL_PROVIDER_ID,
          templateId: OFFICIAL_PROVIDER_ID,
          name: "BigModel API",
          baseURL: "http://127.0.0.1:9/v1",
          models: [TARGET_MODEL, SOURCE_MODEL],
        });
      },
    });

    // Pairing material passes only through memory and loopback, and is not written to the WebDriver log.
    let receivePair!: (url: string) => void;
    const pairing = new Promise<string>((resolve) => {
      receivePair = resolve;
    });
    const receiver = createServer(async (request, response) => {
      response.setHeader("Access-Control-Allow-Origin", "*");
      if (request.method !== "OPTIONS") {
        let value = "";
        for await (const chunk of request) value += String(chunk);
        receivePair(value);
      }
      response.end();
    });
    receiver.listen(0, "127.0.0.1");
    await once(receiver, "listening");
    const address = receiver.address();
    if (!address || typeof address === "string") throw new Error("Missing pairing receiver");
    let mobile: Browser | undefined;
    let page: Page | undefined;
    const artifactDir = process.env.SPARK_E2E_ARTIFACT_DIR!;
    try {
      await browser.execute((port) => {
        const original = navigator.clipboard.writeText.bind(navigator.clipboard);
        (window as MobileWindow).__dmm10RestoreClipboard = () => {
          navigator.clipboard.writeText = original;
        };
        navigator.clipboard.writeText = async (text) => {
          await fetch(`http://127.0.0.1:${port}`, { method: "POST", body: text });
        };
      }, address.port);
      await $(
        'button[aria-label="移动端远程控制"], button[aria-label="Mobile remote control"]',
      ).click();
      await browser.waitUntil(
        () =>
          browser.execute(() => {
            const button = Array.from(
              document.querySelectorAll<HTMLButtonElement>(
                '[data-testid="web-remote-control-dialog-scroll"] button',
              ),
            ).find(
              (node) => /^(复制链接|Copy link)$/.test(node.innerText.trim()) && !node.disabled,
            );
            button?.click();
            return Boolean(button);
          }),
        { timeout: 60_000, timeoutMsg: "DMM-10 配对链接不可用" },
      );
      const pairUrl = await pairing;
      if (new URL(pairUrl).hostname !== "127.0.0.1") throw new Error("Local Web fixture required");
      mobile = await chromium.launch({
        ...e2eMobileBrowserLaunchOptions(),
        headless: true,
        args: process.env.SPARK_E2E_BROWSER_NO_PROXY === "1" ? ["--no-proxy-server"] : [],
      });
      const context = await mobile.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        locale: "zh-CN",
      });
      await seedMobileFixtureLogin(context);
      page = await context.newPage();
      await openMobilePairingPage(page, pairUrl, {
        artifactDir,
        caseMarker: CASE_MARKER,
        phase: "pair",
        readySelector: PROJECT_SELECTOR,
      });

      // Enter the project's new draft, read the scope from the phone store, and construct the phone-side Recent of "official template + source model".
      const openProjectDraft = async () => {
        await page!
          .locator(PROJECT_SELECTOR)
          .getByTestId("virtual-project-create-task")
          .first()
          .tap();
        await page!.locator('[data-mobile-page="chat"]').waitFor();
      };
      await openProjectDraft();
      // Wait for the app to finish language hydration before seeding the source model, so "no matching copy" cannot mask the bubble assertion.
      await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
      const recentKey = await page.evaluate(() => {
        const target = window as MobileWindow;
        const path = target.__forgeTabStoreE2E!.getState().activeWorkspacePath!;
        const projectId = target
          .__forgeSessionStoreE2E!.getState()
          .getWorkspaceState(path).draftProjectId;
        // The phone namespace comes from the pairing parameters; take it from existing keys, to avoid the test side recomputing the device identity.
        const existing = Object.keys(localStorage).find((key) =>
          key.startsWith("spark-composer-workspace-scope:v1:"),
        );
        const scope = existing
          ? (JSON.parse(localStorage.getItem(existing)!) as {
              clientNamespace: string;
              hostId: string;
            })
          : null;
        if (!scope?.clientNamespace.startsWith("mobile:")) {
          throw new Error(`手机草稿作用域未就绪: ${existing ?? "none"}`);
        }
        return `spark-composer-recent:v2:${JSON.stringify([scope.clientNamespace, scope.hostId, projectId ?? null])}`;
      });
      await page.evaluate(
        ({ key, providerId, modelId }) =>
          localStorage.setItem(
            key,
            JSON.stringify({
              modelSelection: { providerId, modelId, options: { reasoningLevel: "disabled" } },
              mode: "build",
              order: 1,
            }),
          ),
        { key: recentKey, providerId: OFFICIAL_PROVIDER_ID, modelId: SOURCE_MODEL },
      );
      // Return to the home page and create again, so this open initializes from the Recent written above.
      await page.getByRole("button", { name: /返回任务首页|Back to task home/ }).tap();
      await openProjectDraft();

      const expectedValue = encodeCustomModelValue(OFFICIAL_PROVIDER_ID, TARGET_MODEL);
      const trigger = page.getByTestId(TID_CHAT_MODEL_SELECT_TRIGGER).first();
      await page.waitForFunction(
        ({ selector, value }) =>
          document.querySelector<HTMLElement>(selector)?.dataset.modelCurrentValue === value,
        { selector: `[data-testid="${TID_CHAT_MODEL_SELECT_TRIGGER}"]`, value: expectedValue },
        { timeout: 30_000 },
      );
      expect(await trigger.getAttribute("data-model-current-value")).toBe(expectedValue);
      // Radix Tooltip also renders a VisuallyHidden copy (role=tooltip, 1px clipped) for aria-describedby to use,
      // and Playwright still regards it as visible; by the overlay structure take only the bubble that is really displayed.
      const guide = page.locator(
        `[data-slot="tooltip-content"] [data-testid="${TID_CHAT_MODEL_GUIDE}"]:not([role="tooltip"] *)`,
      );
      await guide.waitFor({ timeout: 15_000 });
      expect((await guide.innerText()).trim()).toBe(NOTICE_ZH_CN);
      await page.screenshot({ path: join(artifactDir, "dmm-10-mobile-guide.png") });
      // Layout: does not exceed the input box, is at least 8px from the screen edge, and long copy wraps.
      const layout = await page.evaluate(
        ({ guideTestId, triggerTestId, composerTestId }) => {
          const guideElement = Array.from(
            document.querySelectorAll<HTMLElement>(`[data-testid="${guideTestId}"]`),
          ).find((element) => !element.closest('[role="tooltip"]'));
          const bubble = guideElement?.closest<HTMLElement>('[data-slot="tooltip-content"]');
          const trigger = Array.from(
            document.querySelectorAll<HTMLElement>(`[data-testid="${triggerTestId}"]`),
          ).find((element) => element.getClientRects().length > 0);
          const composer = trigger?.closest<HTMLElement>(`[data-testid="${composerTestId}"]`);
          const text = guideElement?.firstElementChild as HTMLElement | null | undefined;
          if (!bubble || !trigger || !composer || !text) return null;
          return {
            bubble: bubble.getBoundingClientRect().toJSON() as DOMRect,
            trigger: trigger.getBoundingClientRect().toJSON() as DOMRect,
            composer: composer.getBoundingClientRect().toJSON() as DOMRect,
            textHeight: text.getBoundingClientRect().height,
            // When line-height is normal, estimate the single-line height as 1.2 times the font size.
            lineHeight:
              Number.parseFloat(getComputedStyle(text).lineHeight) ||
              Number.parseFloat(getComputedStyle(text).fontSize) * 1.2,
            viewport: window.innerWidth,
          };
        },
        {
          guideTestId: TID_CHAT_MODEL_GUIDE,
          triggerTestId: TID_CHAT_MODEL_SELECT_TRIGGER,
          composerTestId: TID_V4_COMPOSER,
        },
      );
      if (!layout) throw new Error("没有找到气泡、模型按钮或输入框");
      console.log(`[DMM-10] 气泡布局 ${JSON.stringify(layout)}`);
      // On the phone there is no room left of the button for a full-line bubble, and collision handling shifts it right; the requirement is that it not exceed the input box and not touch the screen edge.
      expect(layout.bubble.right).toBeLessThanOrEqual(layout.composer.right + 0.5);
      expect(layout.bubble.left).toBeGreaterThanOrEqual(layout.composer.left - 0.5);
      expect(layout.bubble.left).toBeGreaterThanOrEqual(8 - 0.5);
      expect(layout.bubble.right).toBeLessThanOrEqual(layout.viewport - 8 + 0.5);
      if (layout.textHeight < layout.lineHeight * 2 - 1)
        throw new Error(`手机长文案没有换行: ${JSON.stringify(layout)}`);
      expect(
        JSON.parse((await page.evaluate((key) => localStorage.getItem(key), NOTICE_KEY))!),
      ).toEqual({ revision: 1 });
      const migratedRecent = JSON.parse(
        (await page.evaluate((key) => localStorage.getItem(key), recentKey))!,
      ) as { modelSelection: { modelId: string }; mode: string };
      expect(migratedRecent.modelSelection.modelId).toBe(TARGET_MODEL);
      expect(migratedRecent.mode).toBe("build");

      // Phone migration does not write to the desktop: the desktop browser storage has no phone-scope migration marker or bubble record.
      const desktopNotice = await browser.execute(
        (key) => window.localStorage.getItem(key),
        NOTICE_KEY,
      );
      expect(desktopNotice).toBeNull();
    } finally {
      await browser
        .execute(() => (window as MobileWindow).__dmm10RestoreClipboard?.())
        .catch(() => {});
      await page?.close().catch(() => {});
      await mobile?.close().catch(() => {});
      receiver.closeAllConnections();
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  });
});
