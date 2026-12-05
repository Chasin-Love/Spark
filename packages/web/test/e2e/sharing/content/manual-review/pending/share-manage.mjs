// SHARE-MG01: start pnpm dev:web-share:mock first, then run this file; only development fixtures are used.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const baseUrl = process.env.SHARE_E2E_BASE_URL || "http://localhost:5173";
const HOUR_MS = 60 * 60 * 1000;
const browser = await chromium.launch({ channel: "chrome", headless: true });

// main has overflow-x-hidden, so checking only scrollWidth misses clipped cards; also check the left and right bounds of the card, the inline controls, and the expanded menu.
async function noHorizontalOverflow(page) {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth <= innerWidth &&
      [
        ...document.querySelectorAll(
          "[data-share-manage-item], [data-share-manage-item] *, [data-share-manage-menu] *",
        ),
      ].every((node) => {
        const rect = node.getBoundingClientRect();
        return rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
      }),
  );
}

try {
  for (const locale of ["cn/share", "share"]) {
    for (const width of [320, 1280]) {
      for (const theme of ["zai-light", "zai-dark"]) {
        const chinese = locale === "cn/share";
        const t = (zh, en) => (chinese ? zh : en);
        const context = await browser.newContext({ viewport: { width, height: 900 } });
        await context.addInitScript((value) => localStorage.setItem("spark-theme", value), theme);
        const page = await context.newPage();

        // Logged out: the manage page shows the manage-specific login card, instead of being treated as a share-code request for preview.
        await page.goto(`${baseUrl}/${locale}/manage`);
        await page
          .getByRole("heading", {
            name: t("登录后管理分享", "Sign in to manage your shares"),
            exact: true,
          })
          .waitFor();
        await page.locator('[data-share-login-provider="zai"]').click();

        // Logged in: the first page has 20 entries, and after loading more there are 25 in total with no duplicates.
        const items = page.locator("[data-share-manage-item]");
        await items.first().waitFor();
        assert.equal(await items.count(), 20);
        await page.locator('[data-share-manage-load-more="true"]').click();
        await page.waitForFunction(
          () => document.querySelectorAll("[data-share-manage-item]").length === 25,
        );
        assert.equal(await page.locator('[data-share-manage-load-more="true"]').count(), 0);
        const ids = await items.evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("data-share-manage-item")),
        );
        assert.equal(new Set(ids).size, 25);
        assert.equal(await noHorizontalOverflow(page), true);

        // Row settings live in the "..." more menu; the menu content renders in a portal, so locate it from page.
        // While the previous menu's exit animation is running, DismissableLayer is still mounted; clicking the trigger then is treated as an outside click and immediately closes the new menu;
        // So wait for the old menu to unmount first, then wait for data-state=open, to avoid mistaking a closing old menu for an opened one.
        const openMenu = async (row) => {
          await page.locator("[data-share-manage-menu]").waitFor({ state: "detached" });
          await row.locator('[data-share-manage-more="true"]').click();
          await page.locator('[data-share-manage-menu="true"][data-state="open"]').waitFor();
        };
        const menuItem = (name) => page.getByRole("menuitem", { name, exact: true });
        const radio = (name) => page.getByRole("menuitemradio", { name, exact: true });
        const summary = (row) => row.locator("[data-share-manage-summary]");

        // share-1 is a private share: import permission is disabled; making it public requires confirmation, and canceling keeps it private.
        const privateRow = page.locator('[data-share-manage-item="share-1"]');
        await openMenu(privateRow);
        const importOption = page.locator(
          '[data-share-manage-import="true"] [role="menuitemradio"]',
        );
        // The expanded menu must not overflow the viewport either (a submenu was used before; at 320px it was pushed out of the left side of the viewport).
        assert.equal(await noHorizontalOverflow(page), true);
        assert.deepEqual(
          await importOption.evaluateAll((nodes) =>
            nodes.map((n) => n.hasAttribute("data-disabled")),
          ),
          [true, true],
        );
        await radio(t("凭链接查看", "Anyone with the link")).click();
        const publicDialog = page.locator('[data-share-manage-confirm="make_public"]');
        await publicDialog.waitFor();
        await publicDialog.getByRole("button", { name: t("取消", "Cancel"), exact: true }).click();
        await publicDialog.waitFor({ state: "detached" });
        assert.equal(
          await summary(privateRow).getAttribute("data-share-manage-summary"),
          "private",
        );

        // After confirmation it becomes view-by-link + view-only, and import permission is available.
        await openMenu(privateRow);
        await radio(t("凭链接查看", "Anyone with the link")).click();
        await publicDialog
          .getByRole("button", { name: t("确认公开", "Make visible"), exact: true })
          .click();
        await privateRow
          .locator('[data-share-manage-summary="public_readonly"]')
          .getByText(t("仅查看", "View only"), { exact: false })
          .waitFor();
        await openMenu(privateRow);
        assert.deepEqual(
          await importOption.evaluateAll((nodes) =>
            nodes.map((n) => n.hasAttribute("data-disabled")),
          ),
          [false, false],
        );

        // Validity options are constrained by the server-side range: the mock cap is 7 days, and 30 days does not appear in the menu.
        assert.deepEqual(
          await page
            .locator("[data-share-manage-ttl]")
            .evaluateAll((nodes) =>
              nodes.map((n) => Number(n.getAttribute("data-share-manage-ttl"))),
            ),
          [HOUR_MS, 24 * HOUR_MS, 7 * 24 * HOUR_MS],
        );

        // Change validity: 1 hour from now; the summary shows the remaining hours.
        const before = Date.now();
        await page.locator(`[data-share-manage-ttl="${HOUR_MS}"]`).click();
        await page.waitForFunction(
          ({ lower, upper }) => {
            const value = Number(
              document
                .querySelector('[data-share-manage-item="share-1"] [data-share-manage-expires-at]')
                ?.getAttribute("data-share-manage-expires-at"),
            );
            return value >= lower && value <= upper;
          },
          { lower: before + HOUR_MS, upper: Date.now() + HOUR_MS + 5_000 },
        );
        await summary(privateRow)
          .getByText(t("不足 1 小时", "Less than 1 hour left"), { exact: true })
          .or(summary(privateRow).getByText(t("剩余 1 小时", "1 hour left"), { exact: true }))
          .waitFor();

        // Revocation requires confirmation; after revoking, it shows "Revoked" and can be restored.
        const activeRow = page.locator('[data-share-manage-item="share-2"]');
        await openMenu(activeRow);
        await menuItem(t("撤销", "Revoke")).click();
        const revokeDialog = page.locator('[data-share-manage-confirm="revoke"]');
        await revokeDialog.getByRole("button", { name: t("撤销", "Revoke"), exact: true }).click();
        await page
          .locator('[data-share-manage-item="share-2"][data-share-manage-status="revoked"]')
          .waitFor();
        await openMenu(activeRow);
        await menuItem(t("恢复", "Restore")).click();
        await page
          .locator('[data-share-manage-item="share-2"][data-share-manage-status="active"]')
          .waitFor();

        // Deletion requires confirmation; after confirming, it is removed from the list.
        await openMenu(activeRow);
        await menuItem(t("删除", "Delete")).click();
        const deleteDialog = page.locator('[data-share-manage-confirm="delete"]');
        await deleteDialog.getByRole("button", { name: t("删除", "Delete"), exact: true }).click();
        await activeRow.waitFor({ state: "detached" });
        assert.equal(await items.count(), 24);
        assert.equal(await noHorizontalOverflow(page), true);

        // A revoked share shows "Share revoked" on the landing page, and when logged in the landing page has a manage entry.
        await page.goto(`${baseUrl}/${locale}/mock-revoked`);
        await page
          .getByRole("heading", { name: t("分享已撤销", "Share revoked"), exact: true })
          .waitFor();
        await page.goto(`${baseUrl}/${locale}/mock-importable`);
        const manageLink = page.locator('[data-share-manage-link="true"]');
        await manageLink.waitFor();
        assert.equal(await manageLink.getAttribute("href"), `/${locale}/manage`);

        await context.close();
        console.log(`PASS SHARE-MG01 ${locale} ${width} ${theme}`);
      }
    }
  }

  // Slow capabilities response does not block the list: before it returns the menu has no validity group, and after it returns the group appears.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/cn/share/manage`);
    await page.locator('[data-share-login-provider="zai"]').click();
    await page.locator("[data-share-manage-item]").first().waitFor();
    const delayMs = 4_000;
    const startedAt = Date.now();
    await page.goto(`${baseUrl}/cn/share/manage?mockTtlDelayMs=${delayMs}`);
    await page.locator("[data-share-manage-item]").first().waitFor();
    assert.ok(Date.now() - startedAt < delayMs, "列表被 capabilities 慢响应阻塞");
    const row = page.locator('[data-share-manage-item="share-1"]');
    await row.locator('[data-share-manage-more="true"]').click();
    await page.locator('[data-share-manage-menu="true"][data-state="open"]').waitFor();
    assert.equal(await page.locator('[data-share-manage-expiry="true"]').count(), 0);
    await page.keyboard.press("Escape");
    await page.locator("[data-share-manage-menu]").waitFor({ state: "detached" });
    await page.waitForTimeout(Math.max(0, startedAt + delayMs + 500 - Date.now()));
    await row.locator('[data-share-manage-more="true"]').click();
    await page.locator('[data-share-manage-menu="true"][data-state="open"]').waitFor();
    assert.equal(await page.locator("[data-share-manage-ttl]").count(), 3);
    await context.close();
    console.log("PASS SHARE-MG01 slow capabilities");
  }

  // capabilities returns 401 first and the list arrives late with success: the page stays on the login page, and the late list must not show data from the old token.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/cn/share/manage`);
    await page.locator('[data-share-login-provider="zai"]').click();
    await page.locator("[data-share-manage-item]").first().waitFor();
    const delayMs = 1_500;
    await page.goto(`${baseUrl}/cn/share/manage?mockTtlAuthFail=1&mockListDelayMs=${delayMs}`);
    const signIn = page.getByRole("heading", { name: "登录后管理分享", exact: true });
    await signIn.waitFor();
    await page.waitForTimeout(delayMs + 1_000);
    assert.equal(await signIn.count(), 1, "迟到的列表响应把页面改离了登录页");
    assert.equal(await page.locator("[data-share-manage-item]").count(), 0, "登录页上出现了旧列表");
    await context.close();
    console.log("PASS SHARE-MG01 capabilities 401 before late list");
  }
} finally {
  await browser.close();
}
