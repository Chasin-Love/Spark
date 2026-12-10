import {
  TID_MODEL_PROVIDER_API_FORMAT_ITEM,
  TID_MODEL_PROVIDER_API_FORMAT_TRIGGER,
  TID_MODEL_PROVIDER_API_KEY_INPUT,
  TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON,
  TID_MODEL_PROVIDER_BASE_URL_INPUT,
  TID_MODEL_PROVIDER_NAME_EDIT_BUTTON,
  TID_MODEL_PROVIDER_NAME_INPUT,
  TID_MODEL_PROVIDER_NAV_ITEM,
  TID_MODEL_PROVIDER_TEMPLATE_ITEM,
  testId,
} from "@spark/shared/test-ids";
import type { ProviderApiType } from "@spark/provider";
import {
  clickTestIdByDom,
  clickTestIdByWebDriver,
  readModelProviders,
  setInputValueByTestIdDom,
  waitForTestIdByDom,
} from "./desktop-app.js";

export async function createAndConfigurePersonalProvider({
  apiFormat,
  apiKey,
  baseURL,
  providerName,
  templateId,
}: {
  apiFormat?: ProviderApiType;
  apiKey: string;
  baseURL: string;
  providerName: string;
  templateId?: string;
}) {
  const providerIdsBeforeCreate = templateId
    ? new Set((await readModelProviders()).map((provider) => provider.id))
    : null;
  // The Template selection only decides the creation baseline; the Personal Provider is created atomically after the concrete card is clicked.
  // Later fields each auto-save via blur / select; there is no second "add provider" submit action.
  const addProviderClickOptions = {
    timeout: 30_000,
    timeoutMsg: templateId
      ? "设置页没有出现从模板添加供应商入口"
      : "设置页没有出现添加自定义模型供应商入口",
  };
  await clickTestIdByDom(TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON, addProviderClickOptions);
  await clickTestIdByDom(testId(TID_MODEL_PROVIDER_TEMPLATE_ITEM, templateId ?? "custom"), {
    timeout: 15_000,
    timeoutMsg: templateId
      ? `Provider Template 选择页没有出现 ${templateId}`
      : "Provider Template 选择页没有出现自定义供应商入口",
  });
  if (templateId) {
    let createdProviderId: string | undefined;
    await browser.waitUntil(
      async () => {
        createdProviderId = (await readModelProviders()).find(
          (provider) => !providerIdsBeforeCreate?.has(provider.id),
        )?.id;
        return Boolean(createdProviderId);
      },
      {
        timeout: 15_000,
        timeoutMsg: `选择 ${templateId} 后没有创建新的 Personal Provider 实例`,
      },
    );
    if (!createdProviderId) {
      throw new Error(`选择 ${templateId} 后缺少新 Provider ID`);
    }
    // Template creation writes to disk asynchronously. The old detail card is still editable before the switch completes, and renaming immediately would
    // wrongly change the previous instance; wait for the new identity to appear, then precisely select the new instance.
    await clickTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, `custom:${createdProviderId}`), {
      timeout: 15_000,
      timeoutMsg: `新建的 Template Provider 没有进入导航: ${createdProviderId}`,
    });
  }
  await waitForTestIdByDom("model-provider-actions-button", {
    timeout: 15_000,
    timeoutMsg: "原子创建后没有进入新供应商详情",
  });

  await $('[data-testid="model-provider-actions-button"]').click();
  await clickTestIdByDom(TID_MODEL_PROVIDER_NAME_EDIT_BUTTON);
  await setInputValueByTestIdDom(TID_MODEL_PROVIDER_NAME_INPUT, providerName, {
    timeoutMsg: "新供应商名称输入框没有出现",
  });
  await browser.execute((testId) => {
    const input = document.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
    input?.focus();
    input?.blur();
  }, TID_MODEL_PROVIDER_NAME_INPUT);
  await browser.waitUntil(
    () =>
      browser.execute(
        (expectedName, customNavItemPrefix) => {
          // The Provider ID is the stable identity and renaming only updates the label; the display name must not be composed into a navigation key.
          return Array.from(
            document.querySelectorAll<HTMLElement>(`[data-testid^="${customNavItemPrefix}"]`),
          ).some((item) => item.textContent?.trim() === expectedName);
        },
        providerName,
        testId(TID_MODEL_PROVIDER_NAV_ITEM, "custom:"),
      ),
    {
      timeout: 15_000,
      timeoutMsg: `新供应商没有完成原子重命名: ${providerName}`,
    },
  );

  await setInputValueByTestIdDom(TID_MODEL_PROVIDER_BASE_URL_INPUT, baseURL, {
    timeoutMsg: "新供应商 Base URL 输入框没有出现",
  });
  await setInputValueByTestIdDom(TID_MODEL_PROVIDER_API_KEY_INPUT, apiKey, {
    timeoutMsg: "新供应商 API Key 输入框没有出现",
  });

  // Only the API Key's blur submits the connection draft; the old helper triggered blur by opening the format menu,
  // and the post-save detail re-render closes the just-opened menu. Submit and confirm the save first, then do the next step.
  await browser.execute((testId) => {
    document.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)?.blur();
  }, TID_MODEL_PROVIDER_API_KEY_INPUT);
  await browser.waitUntil(
    async () =>
      (await readModelProviders()).some(
        (provider) =>
          provider.name === providerName &&
          provider.apiKey === apiKey &&
          provider.endpoints.baseURL === baseURL,
      ),
    { timeout: 15_000, timeoutMsg: "新供应商连接字段没有保存完成" },
  );
  if (apiFormat) {
    await clickTestIdByWebDriver(TID_MODEL_PROVIDER_API_FORMAT_TRIGGER, {
      timeout: 15_000,
      timeoutMsg: "新供应商 API 格式下拉没有出现",
    });
    const itemId = testId(TID_MODEL_PROVIDER_API_FORMAT_ITEM, apiFormat);
    await waitForTestIdByDom(itemId, { timeout: 15_000 });
    // A Personal overlay without type written inherits the Template; the old snapshot's default protocol is not a valid config.
    // Read the selected state from the actual menu, avoiding misjudging the inherited template protocol as the target protocol.
    if ((await $(`[data-testid="${itemId}"]`).getAttribute("data-state")) === "checked") {
      await browser.keys("Escape");
    } else {
      await clickTestIdByWebDriver(itemId, {
        timeout: 15_000,
        timeoutMsg: `新供应商 API 格式选项没有出现: ${apiFormat}`,
      });
    }
  }
}
