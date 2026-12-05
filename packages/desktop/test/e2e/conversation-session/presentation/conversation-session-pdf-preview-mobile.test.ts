import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import { clearAppData, DEFAULT_WORKSPACE, seedSettings } from "#e2e/helpers/desktop-app";
import { openMobilePairingPage, seedMobileFixtureLogin } from "#e2e/helpers/mobile-pairing";
import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import { obtainUnreadPairingUrl, showMobileTaskHome } from "#e2e/helpers/web-remote-unread";
import { openWorkspaceDraftFromSidebar } from "#e2e/helpers/workspace-agent-warmup";

// Chrome/Edge 111–125 have no URL.parse, and the pdf.js default build calls it directly in getUrlProp() on the main thread,
// so PDF preview with a string URL data source throws TypeError, and react-pdf throws synchronously in an effect, and the whole session area
// is replaced by the error boundary with "这块界面出了点问题" ("Something went wrong with this part of the UI"); the Worker global also lacks Promise.withResolvers.
// This case pastes a PDF into the phone Web input (the data source is a blob URL) and opens the preview, asserting the page renders and
// uses a real Worker rather than degrading to a fake worker. By default regression uses a new Chrome,
// and setting SPARK_E2E_MOBILE_BROWSER_EXECUTABLE can swap in a lower-version browser to verify the legacy build.
const CASE_MARKER = "PDF-MOB-01";
const PDF_FILE = "e2e-pdf-mob-01.pdf";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/pdf-preview-mobile",
);
// A minimal valid PDF (a single blank page), which pdf.js can parse and render into one page canvas.
const MINIMAL_PDF = `%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`;
const REGION_ERROR_TEXT = /这块界面出了点问题|This section ran into a problem/u;
const PDF_ERROR_LOG = /fake worker|URL\.parse|withResolvers|is not a function/iu;

describe("PDF 预览手机 Web 远控", () => {
  before(async function () {
    this.timeout(120000);
    await seedSettings({ locale: "zh-CN", localePreference: "zh-CN" });
    await skipOccupationOnboardingIfPresent();
    await prepareV4ConversationE2E();
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it(`${CASE_MARKER}: 手机输入框粘贴 PDF 后打开预览，pdf.js 用真实 Worker 渲染页面`, async function () {
    this.timeout(240000);
    await openWorkspaceDraftFromSidebar(DEFAULT_WORKSPACE);

    const endpoint = process.env.SPARK_WEB_REMOTE_CONTROL_URL;
    if (!endpoint) throw new Error("mobile fixture missing");
    const pairingUrl = await obtainUnreadPairingUrl(new URL(endpoint).origin);
    const executablePath = process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE;
    const chrome = await chromium.launch({
      ...(executablePath ? { executablePath } : { channel: "chrome" }),
      headless: true,
    });
    const pageErrors: string[] = [];
    const pdfLogs: string[] = [];
    const workerUrls: string[] = [];
    try {
      const context = await chrome.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        locale: "zh-CN",
      });
      await seedMobileFixtureLogin(context);
      const page = await context.newPage();
      page.on("pageerror", (error) => pageErrors.push(error.message));
      page.on("console", (message) => {
        if (PDF_ERROR_LOG.test(message.text()))
          pdfLogs.push(`${message.type()}: ${message.text()}`);
      });
      page.on("worker", (worker) => workerUrls.push(worker.url()));
      await openMobilePairingPage(page, pairingUrl, {
        artifactDir,
        caseMarker: CASE_MARKER,
        phase: "pairing",
        readySelector: '[data-testid="sidebar"], [data-mobile-page="chat"]',
      });
      const browserVersion = chrome.version();
      await showMobileTaskHome(page);
      await mkdir(artifactDir, { recursive: true });
      const dialog = page.getByRole("dialog");
      const pdfPage = dialog.locator(".react-pdf__Page canvas");
      try {
        const project = page.locator('[data-project-name="SparkProject"]');
        await project.waitFor({ timeout: 60000 });
        await project.getByTestId("virtual-project-create-task").tap();
        await page.locator('[data-mobile-page="chat"]').waitFor();
        const pasted = await page.evaluate(
          ({ inputTestId, fileName, content }) => {
            const input = document.querySelector<HTMLElement>(`[data-testid="${inputTestId}"]`);
            const editable =
              input?.querySelector<HTMLElement>('[contenteditable="true"]') ??
              (input?.getAttribute("contenteditable") === "true" ? input : null);
            if (!editable) return false;
            const bytes = Uint8Array.from(content, (char) => char.charCodeAt(0));
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(new File([bytes], fileName, { type: "application/pdf" }));
            editable.focus();
            editable.dispatchEvent(
              new ClipboardEvent("paste", {
                clipboardData: dataTransfer,
                bubbles: true,
                cancelable: true,
              }),
            );
            return true;
          },
          { inputTestId: TID_V4_COMPOSER_INPUT, fileName: PDF_FILE, content: MINIMAL_PDF },
        );
        if (!pasted) throw new Error("手机输入框没有出现，无法粘贴 PDF");
        await page.locator('[data-composer-attachment-kind="pdf"]').first().tap();
        await pdfPage.first().waitFor({ timeout: 30000 });
      } catch (error) {
        // When preview fails the dialog shows only "这个 PDF 已无法预览。" ("This PDF can no longer be previewed."), so the scene text, logs and screenshots are needed to tell the cause apart.
        await page.screenshot({ path: resolve(artifactDir, `${CASE_MARKER}-failure.png`) });
        await writeFile(
          resolve(artifactDir, `${CASE_MARKER}-failure.json`),
          JSON.stringify(
            {
              browserVersion,
              bodyText: await page.locator("body").innerText(),
              pageErrors,
              pdfLogs,
              workerUrls,
            },
            null,
            2,
          ),
        );
        throw error;
      }
      const canvasWidth = await pdfPage
        .first()
        .evaluate((canvas) => (canvas as HTMLCanvasElement).width);
      await page.screenshot({ path: resolve(artifactDir, `${CASE_MARKER}-mobile.png`) });
      await writeFile(
        resolve(artifactDir, `${CASE_MARKER}.json`),
        JSON.stringify({ browserVersion, canvasWidth, pageErrors, pdfLogs, workerUrls }, null, 2),
      );
      expect(canvasWidth).toBeGreaterThan(0);
      expect(REGION_ERROR_TEXT.test(await page.locator("body").innerText())).toBe(false);
      expect(workerUrls.some((url) => url.includes("pdf.worker"))).toBe(true);
      expect(pdfLogs).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await chrome.close();
    }
  });
});
