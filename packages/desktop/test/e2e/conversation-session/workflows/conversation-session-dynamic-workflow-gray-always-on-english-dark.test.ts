import { TID_CHAT_WORKFLOW_RUN_DIGEST } from "@spark/shared";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4PermissionDialog,
} from "#e2e/helpers/v4-conversation";
import { getLatestUpstreamToolResultByToolCallId } from "#e2e/helpers/conversation-session-network";

// English UI and dark theme on the workflow main chain (docs/dynamic-workflow/launch.md, "The confirmation window",
// docs/dynamic-workflow/presentation.md「The chat area」「The run pane」、
// docs/dynamic-workflow/transcript-and-notifications.md「The completion card」、DESIGN.md「Theme Modes」）。
//
// Script names, stages, subagents and replay answers are all ASCII: any CJK appearing on these screens is a missed translation, not model or script text.
// The confirmation window and the running run card are transient, so the theme is switched in place on each screen for sampling (DWI-01 samples wherever it reaches),
// and DWI-02 judges those samples. One run walks through every screen.
const RUN_NAME = "E2E Research Digest";
const AGENTS = ["Digester", "Researcher A", "Researcher B"];
const HELD_AGENT_FIXTURE = "dwi-agent-c";
const RUN_DIGEST = `[data-testid^="${TID_CHAT_WORKFLOW_RUN_DIGEST}"]`;
const COMPLETION_CARD = '[data-workflow-completion-card="true"]';
const RUN_LINE = '[data-workflow-run-line="true"]';
const NOTIFICATION_ROW = '[data-testid^="chat-workflow-notification-row-"]';
const RUN_PHASES = '[data-testid="workflow-run-phases"]';
// The confirmation window has no testid of its own: take the popover wrapping the "Permission required" option list. The aria-label itself is also an English assertion.
const PERMISSION_WINDOW = '.bg-popover:has([role="listbox"][aria-label="Permission required"])';

type ThemeName = "zai-light" | "zai-dark";
// The three tiers in DESIGN.md, "Text colors": Primary is the main reading text, the other two are intentionally de-emphasized auxiliary text.
const TEXT_TOKENS = [
  "--color-foreground",
  "--color-foreground-subtle",
  "--color-foreground-subtlest",
] as const;
type TextToken = (typeof TEXT_TOKENS)[number];
type Rgb = [number, number, number];
interface Paint {
  background: Rgb;
  foreground: Rgb;
  /** The color `--color-popover` resolves to; the confirmation window's background should be exactly it. */
  popoverToken: Rgb;
  /** The three text-token tiers composited onto the current background; UI text should be exactly one of the declared tiers. */
  textTokens: Record<TextToken, Rgb>;
  rootClass: string;
}
type Surface = "window" | "run card" | "completion card" | "notification row" | "run pane";

const paints = new Map<Surface, { token: TextToken } & Record<ThemeName, Paint>>();
let runId = "";

function relativeLuminance(color: Rgb) {
  const [r, g, b] = color.map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: Rgb, b: Rgb) {
  const [high, low] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (high + 0.05) / (low + 0.05);
}

/**
 * Read the text color of the deepest element holding the anchor text, and what background it actually sits on.
 * Computed values may be oklab / lab / color(), uniformly converted to sRGB through canvas; card backgrounds carry alpha (`bg-card/70`),
 * so composite up the ancestor chain until opaque. The Electron root stays transparent for vibrancy, so the chain ends at `--color-background`.
 */
async function readPaint(selector: string, anchor: string): Promise<Paint | null> {
  return browser.execute(
    (scopeSelector: string, anchorText: string, tokenNames: readonly string[]) => {
      type Rgba = [number, number, number, number];
      const context = document.createElement("canvas").getContext("2d", {
        willReadFrequently: true,
      })!;
      const toRgba = (color: string): Rgba => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = "#010203";
        context.fillStyle = color;
        if (context.fillStyle === "#010203" && color !== "#010203") {
          throw new Error(`canvas 解析不了颜色：${color}`);
        }
        context.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data as unknown as Rgba;
        return [r, g, b, a / 255];
      };
      const over = (top: Rgba, under: Rgba): Rgba => {
        const alpha = top[3] + under[3] * (1 - top[3]);
        if (alpha === 0) return [0, 0, 0, 0];
        const mix = (index: 0 | 1 | 2) =>
          (top[index] * top[3] + under[index] * under[3] * (1 - top[3])) / alpha;
        return [mix(0), mix(1), mix(2), alpha];
      };

      const scope = document.querySelector<HTMLElement>(scopeSelector);
      if (!scope || !(scope.textContent ?? "").includes(anchorText)) return null;
      let element: HTMLElement = scope;
      for (;;) {
        const child = Array.from(element.children).find((candidate) =>
          (candidate.textContent ?? "").includes(anchorText),
        );
        if (!(child instanceof HTMLElement)) break;
        element = child;
      }

      const rootStyle = getComputedStyle(document.documentElement);
      let background = toRgba(rootStyle.getPropertyValue("--color-background").trim());
      const chain: HTMLElement[] = [];
      for (let node: HTMLElement | null = element; node; node = node.parentElement) {
        chain.push(node);
      }
      for (const node of chain.reverse()) {
        background = over(toRgba(getComputedStyle(node).backgroundColor), background);
      }
      const foreground = over(toRgba(getComputedStyle(element).color), background);
      const rgb = (color: Rgba) =>
        [Math.round(color[0]), Math.round(color[1]), Math.round(color[2])] as [
          number,
          number,
          number,
        ];
      const popover = toRgba(rootStyle.getPropertyValue("--color-popover").trim());
      const textTokens = Object.fromEntries(
        tokenNames.map((name) => [
          name,
          rgb(over(toRgba(rootStyle.getPropertyValue(name).trim()), background)),
        ]),
      );
      return {
        background: rgb(background),
        foreground: rgb(foreground),
        popoverToken: rgb(popover),
        textTokens: textTokens as Record<TextToken, Rgb>,
        rootClass: document.documentElement.className,
      };
    },
    selector,
    anchor,
    TEXT_TOKENS,
  );
}

async function setThemeAndWait(theme: ThemeName) {
  await browser.execute((value: string) => {
    const actions = (
      window as typeof window & { __testActions?: { setTheme?: (next: string) => void } }
    ).__testActions;
    if (!actions?.setTheme) throw new Error("缺少主题测试入口");
    actions.setTheme(value);
  }, theme);
  await browser.waitUntil(
    async () =>
      browser.execute(
        (expected: string) => document.documentElement.classList.contains(`theme-${expected}`),
        theme,
      ),
    { timeout: 15000, timeoutMsg: `主题没有切到 ${theme}` },
  );
}

/** Switch to a theme and sample only after the color transition settles (two adjacent reads identical). */
async function readSettledPaint(selector: string, anchor: string, theme: ThemeName) {
  await setThemeAndWait(theme);
  let previous = "";
  let settled: Paint | null = null;
  await browser.waitUntil(
    async () => {
      const paint = await readPaint(selector, anchor);
      const current = JSON.stringify(paint);
      const stable = paint !== null && current === previous;
      previous = current;
      settled = paint;
      return stable;
    },
    { timeout: 15000, timeoutMsg: `${selector} 在 ${theme} 下的颜色没有稳定（锚点 ${anchor}）` },
  );
  return settled as unknown as Paint;
}

/** Read both themes' colors in place on the current screen, then return to light; later copy assertions are unaffected. */
async function captureThemes(surface: Surface, selector: string, anchor: string, token: TextToken) {
  const light = await readSettledPaint(selector, anchor, "zai-light");
  const dark = await readSettledPaint(selector, anchor, "zai-dark");
  await setThemeAndWait("zai-light");
  paints.set(surface, { token, "zai-light": light, "zai-dark": dark });
}

/** Collect every CJK-carrying fragment from a screen's visible text and readable attributes; only an empty array proves nothing was left untranslated. */
async function readCjk(selector: string) {
  return browser.execute((scopeSelector: string) => {
    const cjk = /[⺀-鿿豈-﫿＀-￯]/;
    const scope = document.querySelector<HTMLElement>(scopeSelector);
    if (!scope) return [`界面不存在：${scopeSelector}`];
    const found: string[] = [];
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode.textContent ?? "";
      if (cjk.test(text)) found.push(text.trim());
    }
    for (const element of [scope, ...Array.from(scope.querySelectorAll<HTMLElement>("*"))]) {
      for (const attribute of ["aria-label", "title", "placeholder"]) {
        const value = element.getAttribute(attribute) ?? "";
        if (cjk.test(value)) found.push(`[${attribute}] ${value}`);
      }
    }
    return found;
  }, selector);
}

async function readTextContent(selector: string) {
  return browser.execute(
    (scopeSelector: string) => document.querySelector(scopeSelector)?.textContent ?? "",
    selector,
  );
}

async function readPillStatuses(scopeSelector: string) {
  return browser.execute((selector: string) => {
    const statuses: Record<string, string> = {};
    for (const pill of Array.from(
      document.querySelectorAll<HTMLElement>(`${selector} [data-testid="workflow-agent-pill"]`),
    )) {
      // Failure reason: a6fb6916a8 added an sr-only "已完成" (completed) text to a finished subagent pill, so the whole pill's
      // text became "名字+状态" (name+status). The name is read only from `.wf-pill-name`, the status still from data-agent-status.
      const name = pill.querySelector(".wf-pill-name")?.textContent ?? "";
      statuses[name.trim()] = pill.dataset.agentStatus ?? "";
    }
    return statuses;
  }, scopeSelector);
}

describe("动态工作流 · 英文界面与深色主题", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // This spec verifies English copy specifically: the UI language is pinned, not following the host system language.
    await pinE2ELocale("en-US");
    await setThemeAndWait("zai-light");
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWI-01 确认窗、run 卡、侧栏运行行、通知行、完成卡和 run 侧板全程英文文案，没有 CJK 漏翻译", async function () {
    this.timeout(420000);
    // Reverse control: the scan must actually catch Chinese in text nodes and attributes, otherwise the later empty arrays prove nothing.
    await browser.execute(() => {
      const control = document.createElement("div");
      control.id = "dwi-cjk-control";
      control.setAttribute("aria-label", "漏翻译属性");
      control.textContent = "漏翻译文字";
      document.body.append(control);
    });
    expect(await readCjk("#dwi-cjk-control")).toEqual(["漏翻译文字", "[aria-label] 漏翻译属性"]);
    await browser.execute(() => document.getElementById("dwi-cjk-control")?.remove());

    await sendV4Prompt("E2E_DWI_START Study two sources with a workflow and merge the findings.");

    // The confirmation window.
    await waitForV4PermissionDialog();
    await browser.waitUntil(
      async () => (await readTextContent(PERMISSION_WINDOW)).includes("2 phases"),
      { timeout: 30000, timeoutMsg: "确认窗没有写出英文阶段数「2 phases」" },
    );
    const windowText = await readTextContent(PERMISSION_WINDOW);
    expect(windowText).toContain("Run this workflow?");
    expect(windowText).toContain(RUN_NAME);
    expect(windowText).toContain("Show full script");
    expect(await readCjk(PERMISSION_WINDOW)).toEqual([]);
    await captureThemes("window", PERMISSION_WINDOW, "Run this workflow?", "--color-foreground");
    await approveV4Permission();

    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwi_create"))?.isError === false,
      { timeout: 60000, timeoutMsg: "CreateWorkflow 未执行成功" },
    );
    const toolResult = await getLatestUpstreamToolResultByToolCallId("toolu_dwi_create");
    runId = /started in the background with ID: (\S+?)\./.exec(toolResult?.content ?? "")![1]!;

    // Running run card: the summarizer's answer is suspended on a controlled stream, parked at the second stage.
    const digestSelector = `${RUN_DIGEST}[data-workflow-run-id="${runId}"]`;
    const digest = await $(digestSelector);
    await digest.waitForDisplayed({ timeout: 120000 });
    await browser.waitUntil(
      async () => {
        const pills = await readPillStatuses(digestSelector);
        return (
          pills["Researcher A"] === "done" &&
          pills["Researcher B"] === "done" &&
          pills["Digester"] === "running"
        );
      },
      { timeout: 120000, timeoutMsg: "第一阶段没有完成，或 Digester 没有进入运行态" },
    );
    expect(Object.keys(await readPillStatuses(digestSelector)).sort()).toEqual(AGENTS);
    expect(await readTextContent(`${digestSelector} [data-testid="workflow-card-kind"]`)).toContain(
      "Workflow running",
    );
    expect(await readTextContent(`${digestSelector} [data-testid="workflow-card-name"]`)).toContain(
      RUN_NAME,
    );
    const stationTexts = await browser.execute(
      (selector: string) =>
        Array.from(
          document.querySelectorAll(`${selector} [data-testid="workflow-timeline-station"]`),
        ).map((station) => station.textContent ?? ""),
      digestSelector,
    );
    expect(stationTexts).toEqual([
      expect.stringContaining("Research"),
      expect.stringContaining("Digest"),
    ]);
    expect(await readCjk(digestSelector)).toEqual([]);
    await captureThemes("run card", digestSelector, RUN_NAME, "--color-foreground-subtle");

    // The sidebar running row writes the current stage name.
    await $(RUN_LINE).waitForDisplayed({ timeout: 60000 });
    await browser.waitUntil(async () => (await readTextContent(RUN_LINE)).includes("Digest"), {
      timeout: 60000,
      timeoutMsg: "侧栏运行行没有写出当前阶段「Digest」",
    });
    expect(await readCjk(RUN_LINE)).toEqual([]);

    await releaseControlledReplay(HELD_AGENT_FIXTURE);
    await browser.waitUntil(
      async () => (await digest.getAttribute("data-workflow-run-status")) === "completed",
      { timeout: 120000, timeoutMsg: "run 没有到达完成态" },
    );
    expect(await readTextContent(`${digestSelector} [data-testid="workflow-card-kind"]`)).toContain(
      "Workflow completed",
    );
    expect(await readCjk(digestSelector)).toEqual([]);
    await waitForV4AssistantMessageContaining("E2E_DWI_DONE", 120000);

    // The launch row summary. A finished round's tool rows live in a fold, and the launch row is in the first round: expand first.
    await browser.execute(() => {
      const first = document.querySelector<HTMLElement>(
        '[data-testid^="chat-assistant-history-trigger-"]',
      );
      if (first?.dataset.historyOpen === "false") first.click();
    });
    const summarySelector = `[data-testid="workflow-tool-summary"][data-workflow-run-id="${runId}"]`;
    await browser.waitUntil(
      async () => /3 subagents/.test(await readTextContent(summarySelector)),
      { timeout: 30000, timeoutMsg: "发起行摘要没有写出英文的子代理计数" },
    );
    expect(await readCjk(summarySelector)).toEqual([]);

    // Notification row: kindLabel + name, the expanded body is the return value.
    const row = await $(NOTIFICATION_ROW);
    await row.waitForDisplayed({ timeout: 60000 });
    const rowText = await readTextContent(NOTIFICATION_ROW);
    expect(rowText).toContain("Workflow completed");
    expect(rowText).toContain(RUN_NAME);
    await row.$('[role="button"]').click();
    const result = await row.$('[data-testid="workflow-notification-result"]');
    await result.waitForDisplayed({ timeout: 10000 });
    // The JSON result is drawn in CodeViewer's shadow DOM, unreachable by textContent: use getText here.
    await expect(result).toHaveText(expect.stringContaining("E2E_DWI_ANSWER_C"));
    expect(await readCjk(NOTIFICATION_ROW)).toEqual([]);
    // Failure reason: d6b55b9d5e unified tool row summary colors, changing the non-running kindLabel to Secondary
    // (text-foreground-subtle); the notification row reuses ToolLayout, same family as tool rows, no longer Tertiary.
    await captureThemes(
      "notification row",
      NOTIFICATION_ROW,
      "Workflow completed",
      "--color-foreground-subtle",
    );

    // Completion card: kind, name, the four grid numbers' labels. Read only after the count-up animation ends.
    const card = await $(COMPLETION_CARD);
    await card.waitForDisplayed({ timeout: 60000 });
    await browser.waitUntil(
      async () =>
        (await card
          .$('[data-testid="workflow-completion-figure-subagents"]')
          .getAttribute("data-value")) === "3" &&
        (await card
          .$('[data-testid="workflow-completion-figure-phases"]')
          .getAttribute("data-value")) === "2",
      { timeout: 10000, timeoutMsg: "完成卡的子代理 / 阶段数字不是 3 / 2" },
    );
    const cardText = await readTextContent(COMPLETION_CARD);
    expect(cardText).toContain("Workflow completed");
    expect(cardText).toContain(RUN_NAME);
    expect(
      await readTextContent(`${COMPLETION_CARD} [data-testid="workflow-completion-figures"]`),
    ).toEqual(expect.stringMatching(/time[\s\S]*tokens[\s\S]*subagents[\s\S]*phases/i));
    expect(await readCjk(COMPLETION_CARD)).toEqual([]);
    await captureThemes(
      "completion card",
      COMPLETION_CARD,
      "Workflow completed",
      "--color-foreground",
    );

    // Run side panel: two English stages, the result panel reads "Result".
    await card.$('[data-testid="workflow-card-open-details"]').click();
    await $(RUN_PHASES).waitForDisplayed({ timeout: 60000 });
    const paneSelector = `div[data-workflow-run-id="${runId}"]:has(${RUN_PHASES})`;
    const toggles = await browser.execute(
      (selector: string) =>
        Array.from(
          document.querySelectorAll(`${selector} [data-testid="workflow-run-phase-toggle"]`),
        ).map((toggle) => toggle.textContent ?? ""),
      RUN_PHASES,
    );
    expect(toggles).toEqual([
      expect.stringContaining("Research"),
      expect.stringContaining("Digest"),
    ]);
    expect(await readTextContent(paneSelector)).toContain("Result");
    expect(await readCjk(paneSelector)).toEqual([]);
    await captureThemes("run pane", RUN_PHASES, "Research", "--color-foreground");
  });

  it("DWI-02 同一批界面在深色主题下画深色 token：背景和文字都与浅色不同，文字对比度够读", async function () {
    expect([...paints.keys()].sort()).toEqual([
      "completion card",
      "notification row",
      "run card",
      "run pane",
      "window",
    ]);
    const failures: string[] = [];
    for (const [surface, { token, "zai-light": light, "zai-dark": dark }] of paints) {
      const describePaint = JSON.stringify({ light, dark });
      if (!dark.rootClass.split(" ").includes("dark")) {
        failures.push(`${surface}: 深色下根节点没有 dark class ${describePaint}`);
      }
      if (light.rootClass.split(" ").includes("dark")) {
        failures.push(`${surface}: 浅色下根节点仍有 dark class ${describePaint}`);
      }
      if (relativeLuminance(dark.background) >= 0.1) {
        failures.push(`${surface}: 深色背景不够深 ${describePaint}`);
      }
      if (relativeLuminance(light.background) <= 0.6) {
        failures.push(`${surface}: 浅色背景不够浅 ${describePaint}`);
      }
      if (relativeLuminance(dark.foreground) <= relativeLuminance(dark.background)) {
        failures.push(`${surface}: 深色下文字没有比背景亮 ${describePaint}`);
      }
      for (const [theme, paint] of [
        ["light", light],
        ["dark", dark],
      ] as const) {
        // The text draws the declared token tier (tolerance 3 after compositing; canvas conversion has rounding error).
        const expected = paint.textTokens[token];
        if (paint.foreground.some((channel, index) => Math.abs(channel - expected[index]!) > 3)) {
          failures.push(`${surface}: ${theme} 文字不是 ${token} ${describePaint}`);
        }
        // Primary is the main reading text and must be readable; Secondary / Tertiary are intentionally de-emphasized and exempt from this floor.
        const ratio = contrastRatio(paint.foreground, paint.background);
        if (token === "--color-foreground" && ratio < 4.5) {
          failures.push(`${surface}: ${theme} 对比度 ${ratio.toFixed(2)} < 4.5 ${describePaint}`);
        }
      }
    }
    // The confirmation window is an opaque `bg-popover`: its background should resolve exactly to the current theme's token, not a hardcoded color.
    const windowPaint = paints.get("window")!;
    for (const paint of [windowPaint["zai-light"], windowPaint["zai-dark"]]) {
      if (paint.background.some((channel, index) => channel !== paint.popoverToken[index])) {
        failures.push(`window: 背景不等于 --color-popover ${JSON.stringify(paint)}`);
      }
    }
    expect(failures).toEqual([]);
  });
});
