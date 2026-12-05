import { TID_TASK_SETTINGS_BUTTON } from "@spark/shared/test-ids";
import { sel } from "./selectors.js";

// A new isolated profile's career onboarding covers the workspace; complete it through the real UI, without faking business records.
// keepCloudDialog: marketing dedicated cases assert the placement popup itself, pass true to keep the popup.
export async function skipOccupationOnboardingIfPresent(
  options: { keepCloudDialog?: boolean } = {},
) {
  await browser.waitUntil(
    async () =>
      (await $('[data-testid="onboarding-page"]').isExisting()) ||
      (await $(sel(TID_TASK_SETTINGS_BUTTON)).isExisting()),
    { timeout: 30000 },
  );
  // A new isolated profile may enter the career onboarding; skip the three steps through the real UI, without changing global test fixtures.
  for (
    let step = 0;
    step < 3 && (await $('[data-testid="onboarding-page"]').isExisting());
    step++
  ) {
    if (!options.keepCloudDialog) {
      await closeCloudContentDialogIfPresent();
    }
    const skip = $('//button[normalize-space(.)="Skip" or normalize-space(.)="跳过"]');
    await skip.waitForClickable({ timeout: 15000 });
    await skip.click();
  }
  await $('[data-testid="onboarding-page"]').waitForExist({ reverse: true, timeout: 15000 });
}

// The test backend's real marketing placement (such as the 2026-11 version intro popup) covers the onboarding page, leaving "skip" never clickable,
// and the whole case fails right at the start. The popup is part of the real flow: when it appears, close it as a user would; when it does not, do not wait.
async function closeCloudContentDialogIfPresent() {
  const dialog = $('[data-testid="cloud-content-dialog"]');
  if (!(await dialog.isDisplayed())) return;
  await dialog.$('[data-slot="dialog-close"]').click();
  await dialog.waitForExist({ reverse: true, timeout: 15000 });
}

// Exit onboarding with the product-supported Escape (the same closeOnboarding path as the "exit onboarding" button, and independent of the UI language):
// it persists only the dismissed decision, unlike "skip" which lands memoryEnabled and other preferences as conservative defaults,
// for the generic workspace-ready wait to use.
export async function dismissOccupationOnboarding() {
  await browser.keys("Escape");
}
