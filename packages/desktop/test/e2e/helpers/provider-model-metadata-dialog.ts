import { Key } from "webdriverio";

/** The dedicated parameter regression explicitly configures Personal tiers and Map, not relying on the built-in model catalog continuing to list old models. */
export async function configureProviderModelReasoning(
  levels: readonly [string, string],
  map: string,
) {
  const dialog = $('[role="dialog"]');
  const chips = '[data-model-reasoning-chip="true"]';
  if (!(await dialog.$(chips).isDisplayed())) {
    await dialog.$("[data-model-advanced-trigger]").click();
  }
  await browser.waitUntil(
    async () =>
      !(await dialog.$('[role="status"]').isExisting()) && (await dialog.$$(chips).length) === 2,
    { timeout: 15000, timeoutMsg: "模型能力解析没有完成并提供通用两档" },
  );
  for (const [index, level] of levels.entries()) {
    await dialog.$$(chips)[index]!.$("button").click();
    const input = dialog.$('[data-model-reasoning-level-input="true"]');
    await input.waitForDisplayed();
    // WebDriver clear triggers a blur submit and unmounts the inline edit box; real select-all typing keeps the same editing session.
    await browser.keys([process.platform === "darwin" ? Key.Command : Key.Control, "a"]);
    await input.addValue(level);
    await browser.keys("Enter");
    await browser.waitUntil(
      async () => (await dialog.$$(chips)[index]!.$("button").getText()) === level,
      { timeout: 5000, timeoutMsg: `个人推理档位没有写入 ${level}` },
    );
  }
  const editor = dialog.$('[data-model-reasoning-level-map-editor="true"] textarea');
  if (!(await editor.isDisplayed())) await dialog.$("[data-model-advanced-trigger]").click();
  await editor.setValue(map);
  expect(await editor.getValue()).toBe(map);
}

export async function saveProviderModelMetadataDialog(label: string) {
  // Fix reason: after the model ID changes, a debounced query fetches the catalog's max output tokens, and during the query the
  // save button is disabled per the product contract. The old case clicked as soon as the button existed; a disabled click is actually
  // a no-op, and the provider prerequisite failure was then misreported as a business failure of the concrete model or Fork.
  await browser.waitUntil(
    async () =>
      browser.execute(() => {
        const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
        const saveButton = Array.from(
          dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
        ).find((button) => {
          const text = button.innerText.replace(/\s+/g, " ").trim();
          return text === "保存" || text.startsWith("Save");
        });
        if (!saveButton || saveButton.disabled || dialog?.querySelector('[role="status"]')) {
          return false;
        }
        saveButton.click();
        return true;
      }),
    {
      timeout: 15000,
      timeoutMsg: `新增 ${label} 模型 metadata 保存按钮没有结束 catalog 查询并进入可点击状态`,
    },
  );
  await browser.waitUntil(
    () => browser.execute(() => !document.querySelector<HTMLElement>('[role="dialog"]')),
    {
      timeout: 10000,
      timeoutMsg: `新增 ${label} 模型 metadata 弹窗保存后没有关闭`,
    },
  );
}
