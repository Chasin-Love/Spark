import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { BrowserContext, ConsoleMessage, Page, Request } from "playwright-core";
import { WEB_REMOTE_CONTROL_FIXTURE_CREDENTIALS } from "#e2e/helpers/web-remote-control-session-events-fixture";

/** Desktop's synthetic account does not enter a new browser context automatically; only fills in the login prerequisite for an already enabled loopback fixture. */
export async function seedMobileFixtureLogin(context: BrowserContext): Promise<void> {
  const endpoint = process.env.SPARK_E2E_REMOTE_AUTH_GATE_URL;
  if (!endpoint || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoint).hostname))
    return;
  await context.addInitScript((credentials) => {
    if (!location.protocol.startsWith("http")) return;
    for (const [key, value] of Object.entries(credentials)) localStorage.setItem(key, value);
  }, WEB_REMOTE_CONTROL_FIXTURE_CREDENTIALS);
}

function publicUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return "<invalid-url>";
  }
}

/** Pairing parameters stay only in memory; errors, console and page text must not carry them into diagnostic records. */
export function redactMobileDiagnosticText(text: string, pairingUrl: string): string {
  const url = new URL(pairingUrl);
  const values = [
    ...url.searchParams.values(),
    ...new URLSearchParams(url.hash.slice(1)).values(),
    url.hash.slice(1),
  ];
  let result = text.split(pairingUrl).join(publicUrl(pairingUrl));
  for (const value of values) {
    if (value.length < 4) continue;
    result = result.split(value).join("<REDACTED>");
  }
  return result.replace(/https?:\/\/[^\s"'<>]+/gu, publicUrl);
}

/** Keep the real phone page pairing chain, while saving the failure scene before closing the Playwright context. */
export async function openMobilePairingPage(
  page: Page,
  pairingUrl: string,
  options: { artifactDir: string; caseMarker: string; phase: string; readySelector: string },
): Promise<void> {
  const redact = (value: string) => redactMobileDiagnosticText(value, pairingUrl);
  const failures: string[] = [];
  const record = (value: string) => {
    if (failures.length < 50) failures.push(redact(value));
  };
  const onConsole = (message: ConsoleMessage) => {
    if (message.type() === "error") record(message.text());
  };
  const onPageError = (error: Error) => record(error.message);
  const onRequestFailed = (request: Request) =>
    record(`${publicUrl(request.url())}: ${request.failure()?.errorText ?? "request failed"}`);
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("requestfailed", onRequestFailed);
  try {
    // Fix reason: on Windows, Vite's cold start first transforms the whole remote entry dependency on demand, and domcontentloaded measures up to ~57s (hot cache only ~11s),
    // so the old 45s timeout fails reliably on a cold cache; relaxed to 120s, still based on the real page load, with no fixed wait added.
    await page.goto(pairingUrl, { waitUntil: "domcontentloaded", timeout: 120_000 });
    // The new home page already shows shared projects/tasks and no longer renders the old "connected" copy; it must wait for the real content the caller specifies.
    // Desktop's phone connection state is still checked by each case independently; an empty sidebar cannot serve as pairing success evidence.
    const connected = page.locator(options.readySelector);
    const onboarding = page.getByTestId("onboarding-page");
    // The isolated test account may not have finished onboarding; complete initialization through the real "three-step skip".
    // Clicking only close does not save the record, and when the bridge recovery rebuilds Root the onboarding covers the session again.
    await connected.or(onboarding).first().waitFor({ timeout: 60_000 });
    if (await onboarding.isVisible()) {
      for (const step of [1, 2, 3]) {
        await onboarding
          .locator('li[aria-current="step"]')
          .filter({ hasText: `${step}.` })
          .waitFor();
        await onboarding.getByRole("button", { name: /^(跳过|Skip)$/u }).click();
      }
      // The Source Host does not necessarily provide an onboarding record channel; exit normally when it is still visible after the preference save completes,
      // letting remote-control cases depend only on the saved initialization preference, not on the onboarding record channel's availability.
      await page.waitForFunction(() => {
        const onboarding = document.querySelector('[data-testid="onboarding-page"]');
        return (
          !onboarding ||
          Array.from(onboarding.querySelectorAll("button")).some(
            (button) =>
              /^(开始使用|Get started)$/u.test(button.textContent?.trim() ?? "") &&
              !button.disabled,
          )
        );
      });
      if (await onboarding.isVisible()) {
        const saveError = onboarding.getByRole("alert");
        if (await saveError.isVisible()) {
          throw new Error(`首次引导偏好保存失败：${await saveError.textContent()}`);
        }
        await onboarding.getByRole("button", { name: /退出引导|Exit onboarding/u }).click();
      }
      await onboarding.waitFor({ state: "hidden", timeout: 30_000 });
    }
    await connected.waitFor({ timeout: 60_000 });
  } catch (error) {
    const prefix = resolve(
      options.artifactDir,
      `mobile-${options.phase.replace(/[^a-z0-9-]/giu, "-")}`,
    );
    try {
      await mkdir(options.artifactDir, { recursive: true });
      const snapshot = await page.evaluate(() => ({
        title: document.title,
        text: (document.body?.innerText ?? "").slice(0, 6000),
        testIds: Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).map(
          (node) => node.dataset.testid,
        ),
        scripts: Array.from(document.scripts)
          .map((node) => node.src)
          .filter(Boolean),
      }));
      await writeFile(
        `${prefix}.json`,
        JSON.stringify(
          {
            url: publicUrl(page.url()),
            ...snapshot,
            text: redact(snapshot.text),
            scripts: snapshot.scripts.map(publicUrl),
            failures,
          },
          null,
          2,
        ),
      );
      await page.screenshot({ path: `${prefix}.png`, fullPage: true });
    } catch (captureError) {
      record(`诊断采集失败: ${String(captureError)}`);
    }
    throw new Error(
      `${options.caseMarker}: 手机配对失败；${redact(String(error))}；${failures.join(" | ")}`,
    );
  } finally {
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
    page.off("requestfailed", onRequestFailed);
  }
}
