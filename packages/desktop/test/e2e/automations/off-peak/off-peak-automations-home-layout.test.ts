import {
  restartIntoWorkspace,
  seedBigModelConnectionSelection,
  seedBigModelOAuthCredential,
} from "#e2e/helpers/model-provider-restart";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TID_AUTOMATION_CREATE_MANUALLY,
  TID_AUTOMATIONS_OPEN,
  TID_OFFPEAK_CREATE_BUTTON,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  restoreElectronRendererContentSize,
  setCurrentElectronRendererContentSize,
  type ElectronRendererContentSizeSnapshot,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

/**
 * Figma 4798:2443 empty home layout regression.
 *
 * Reason for the fix: the old home put the keep-awake notice bar before the empty state, and stretched the templates into three columns;
 * wide-screen screenshots therefore showed deviations in order, width and card density at the same time. Here the geometric relations
 * of the real renderer are verified, to avoid misjudging by statically reading Tailwind classes alone.
 */
describe("Automations 空首页 Figma 布局 E2E", () => {
  let rendererSizeSnapshot: ElectronRendererContentSizeSnapshot | undefined;

  after(async () => {
    if (rendererSizeSnapshot) {
      await restoreElectronRendererContentSize(rendererSizeSnapshot);
    }
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("按空状态、保持唤醒、两组双列模板的顺序渲染", async function () {
    this.timeout(150000);

    await prepareV4ConversationE2E({ skipProvider: true });
    // The gateway replaces only exposure and ticket fetching; the Registry model needs a real isolated account and connection preconditions.
    await restartIntoWorkspace({
      afterElectronProcessExit: async () => {
        await seedBigModelConnectionSelection({ kind: "individual-coding-plan" });
        await seedBigModelOAuthCredential();
      },
    });
    // Reason for the fix: Electron 41 does not implement the
    // Browser.getWindowForTarget that WebDriver window/rect depends on, so the renderer viewport must be adjusted through BrowserWindow.
    // The macOS work area may be smaller than 960px; this case needs only the wide-screen two-column breakpoint, and an unreachable height must not
    // be treated as a product layout contract.
    rendererSizeSnapshot = await setCurrentElectronRendererContentSize(1440);
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, {
      timeoutMsg: "侧栏没有出现 Automations 入口",
    });
    await waitForTestIdByDom(TID_OFFPEAK_CREATE_BUTTON, {
      timeoutMsg: "闲时任务创建按钮没有出现（mock 灰度未命中？）",
    });
    await browser.waitUntil(
      async () =>
        browser.execute(() =>
          [
            "[data-automations-content]",
            "[data-automations-empty-state]",
            "[data-automations-keep-awake]",
            "[data-automations-idle-templates]",
            "[data-automations-scheduled-templates]",
          ].every((selector) => document.querySelector(selector)?.getBoundingClientRect().width),
        ),
      {
        timeout: 10000,
        timeoutMsg: "Automations 空首页组件没有完整渲染",
      },
    );
    // Bug cause: the template section already has a width at the skeleton stage; the old E2E read the grid immediately,
    // and mistook the 4 skeleton cards and accessibility text nodes for 5 real template cards.
    await browser.waitUntil(
      () =>
        browser.execute(() =>
          ["[data-automations-idle-templates]", "[data-automations-scheduled-templates]"].every(
            (selector) => {
              const section = document.querySelector<HTMLElement>(selector);
              return (
                section?.getAttribute("aria-busy") === "false" &&
                !section.querySelector("[data-automation-template-skeleton-card]")
              );
            },
          ),
        ),
      {
        timeout: 30000,
        timeoutMsg: "Automations 模板仍处于 skeleton 加载态",
      },
    );

    const layout = await browser.execute(
      (offPeakCreateTestId, manualCreateTestId) => {
        const requireElement = (selector: string): HTMLElement => {
          const element = document.querySelector<HTMLElement>(selector);
          if (!element) throw new Error(`Missing element: ${selector}`);
          return element;
        };
        const rect = (element: HTMLElement) => {
          const value = element.getBoundingClientRect();
          return {
            top: value.top,
            right: value.right,
            bottom: value.bottom,
            left: value.left,
            width: value.width,
            height: value.height,
          };
        };
        const gridMetrics = (section: HTMLElement) => {
          const grid = section.querySelector<HTMLElement>(".grid");
          if (!grid) throw new Error("Missing template grid");
          return {
            columns: getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length,
            cards: grid.children.length,
            firstCardRadius:
              grid.querySelector("button") instanceof HTMLElement
                ? getComputedStyle(grid.querySelector("button") as HTMLElement).borderRadius
                : "",
          };
        };

        const content = requireElement("[data-automations-content]");
        const empty = requireElement("[data-automations-empty-state]");
        const keepAwake = requireElement("[data-automations-keep-awake]");
        const idle = requireElement("[data-automations-idle-templates]");
        const scheduled = requireElement("[data-automations-scheduled-templates]");
        const manualCreate = requireElement(`[data-testid="${manualCreateTestId}"]`);
        const idleCreate = requireElement(`[data-testid="${offPeakCreateTestId}"]`);
        const contentStyle = getComputedStyle(content);

        return {
          contentWidth:
            content.getBoundingClientRect().width -
            Number.parseFloat(contentStyle.paddingLeft) -
            Number.parseFloat(contentStyle.paddingRight),
          empty: rect(empty),
          keepAwake: rect(keepAwake),
          idle: rect(idle),
          scheduled: rect(scheduled),
          manualCreate: rect(manualCreate),
          idleCreate: rect(idleCreate),
          emptyRadius: getComputedStyle(empty).borderRadius,
          keepAwakeRadius: getComputedStyle(keepAwake).borderRadius,
          idleGrid: gridMetrics(idle),
          scheduledGrid: gridMetrics(scheduled),
        };
      },
      TID_OFFPEAK_CREATE_BUTTON,
      TID_AUTOMATION_CREATE_MANUALLY,
    );

    // The unified Settings content box is currently max-w-4xl (896px) + 32px padding on each side, so the inner column should be 832px;
    // the old 802px is a historical value from before the Settings frame was converged, and can no longer serve as the regression baseline for the current layout.
    assertNear(layout.contentWidth, 832, 1, "桌面内容列宽度");
    assertNear(layout.empty.height, 226, 1, "空状态卡高度");
    assertNear(layout.keepAwake.height, 44, 1, "Keep-awake 提示条高度");
    assertNear(layout.keepAwake.top - layout.empty.bottom, 16, 1, "空状态与提示条间距");
    if (!(layout.empty.top < layout.keepAwake.top && layout.keepAwake.top < layout.idle.top)) {
      throw new Error("主页顺序不是空状态 → Keep-awake → Idle-time template");
    }
    if (!(layout.idle.top < layout.scheduled.top)) {
      throw new Error("Scheduled task template 没有位于 Idle-time task template 之后");
    }
    if (!(layout.manualCreate.right < layout.idleCreate.left)) {
      throw new Error("空状态按钮顺序不是 Create via chat → Idle-time task");
    }
    // Reason for the fix: the Keep-awake notice bar has been unified to 10px by the current design contract, and the old E2E still asserted 8px,
    // which falsely reported a failure when the actual layout matched the UI unit contract.
    if (layout.emptyRadius !== "16px" || layout.keepAwakeRadius !== "10px") {
      throw new Error(
        `圆角不符合设计映射：empty=${layout.emptyRadius}, keepAwake=${layout.keepAwakeRadius}`,
      );
    }
    assertTemplateGrid(layout.idleGrid, "Idle-time task template", 3);
    assertTemplateGrid(layout.scheduledGrid, "Scheduled task template", 4);

    if (process.env.SPARK_E2E_VISUAL_CAPTURE === "1") {
      await browser.saveScreenshot(join(tmpdir(), "forge-automations-home-4798-2443.png"));
    }
  });
});

function assertNear(actual: number, expected: number, tolerance: number, label: string): void {
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(`${label}应为 ${expected}px，实际为 ${actual}px`);
  }
}

function assertTemplateGrid(
  grid: { columns: number; cards: number; firstCardRadius: string },
  label: string,
  expectedCards: number,
): void {
  if (grid.columns !== 2 || grid.cards !== expectedCards || grid.firstCardRadius !== "12px") {
    throw new Error(
      `${label} 应为双列 ${expectedCards} 卡且卡片圆角 12px，实际 columns=${grid.columns}, cards=${grid.cards}, radius=${grid.firstCardRadius}`,
    );
  }
}
