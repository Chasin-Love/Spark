import { TID_CHAT_MODEL_SELECT_TRIGGER } from "@spark/shared/test-ids";
import {
  E2E_BIGMODEL_PLAN_PROVIDER_ID,
  E2E_PLAN_FIRST_MODEL,
  restartIntoWorkspace,
  seedBigModelConnectionSelection,
  seedBigModelOAuthCredential,
  seedHighspeedLoginCredential,
  seedPersistedModelSelection,
  seedStartPlanRecommendationDismissed,
  waitForSelectedModel,
} from "./model-provider-restart.js";
import { skipOccupationOnboardingIfPresent } from "./occupation-onboarding.js";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  switchV4Model,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "./v4-conversation.js";

interface HighspeedEntranceProbe {
  observer: MutationObserver;
  state: { diffusionMounted: boolean };
}

interface HighspeedComposerProbe {
  observer: MutationObserver;
  state: { highspeedSeen: boolean };
}

export interface HighspeedEntranceSnapshot {
  /** Whether the diffusion Canvas ever mounted after the probe starts; null when the probe is missing, avoiding a negative assertion passing on empty. */
  diffusionMounted: boolean | null;
  entrance: string | null;
  modelIndicatorVisible: boolean;
  phase: string | null;
}

// Bug root cause: in Built-in Provider Config (revision 31), Team Coding Plan's and the BigModel acceleration card's
// builtinModelIds both have only GLM-5.3 / GLM-5.3-Flash left; continuing to seed GLM-5.2 gets judged as an out-of-catalog model,
// the toolbar falls back to the first model, and waitForSelectedModel fails before the draw. Switched to GLM-5.3, shared by both catalogs.
const HIGHSPEED_E2E_MODEL = E2E_PLAN_FIRST_MODEL;
const HIGHSPEED_E2E_CONNECTION = {
  kind: "team-coding-plan",
  productId: "product-team-a",
  organizationId: "org-team-a",
  projectId: "proj-team-a",
} as const;

declare global {
  interface Window {
    __zcodeHighspeedEntranceProbe?: HighspeedEntranceProbe;
    __zcodeHighspeedComposerProbe?: HighspeedComposerProbe;
  }
}

/**
 * Shared preparation for Highspeed draw cases: Coding Plan credentials, Team scope, session model and Host Mock scenario
 * (scenarios are injected per spec file, see highspeed-mock-env.ts). Related cases go through the same preparation chain,
 * so the `hit-fast` case is also the positive control of the eligibility chain, and negative assertions of non-hit cases do not pass on empty.
 */
export async function prepareHighspeedDrawWorkspace() {
  // Bug root cause: the career onboarding judges first run by "whether the machine already has a Task", and every spec's isolated HOME has no Task,
  // so the onboarding covers the workspace, prepareV4ConversationE2E fails directly without the main UI, and not one Highspeed assertion ran.
  // Skip the onboarding through the real UI (same helper as other cases), without faking the onboarding record.
  await skipOccupationOnboardingIfPresent();
  await prepareV4ConversationE2E({ skipProvider: true });
  await seedBigModelOAuthCredential();
  // Highspeed inference and draw share dual credentials; an ordinary draw mock would bypass inference auth, and the creation-stage fallback case does not.
  // Without the login JWT, prepareTurn degrades before injecting the execution Selection, and the test cannot reach the target failure point.
  await seedHighspeedLoginCredential();
  // After the Provider refactor, connection methods record a structured selection by family (no longer a `coding-plan:<id>` string key),
  // and E2E_BIGMODEL_PLAN_PROVIDER_ID is exactly Team Coding Plan, so the Team scope must be seeded along,
  // otherwise the account access context cannot be resolved during acceleration card requests.
  await seedBigModelConnectionSelection(HIGHSPEED_E2E_CONNECTION);
  // Fix reason: the seeded BigModel login identity has trial quota under the Start Plan mock, and submitting pops
  // a "trial plan has available quota" recommendation that blocks the first send (the local rerun video stops at that popup, timing out the whole case).
  // Highspeed cases do not verify that recommendation, so it is turned off per the user's "do not show again" preference.
  await seedStartPlanRecommendationDismissed();
  // Bug root cause: since 2026-09-10, Team Coding Plan's official request chain accepts only HTTPS Endpoints. The old implementation rewrote the
  // Provider to an HTTP Mock Endpoint, so every turn failed at the model creation stage and the timeline
  // stayed empty. Keep the built-in HTTPS Endpoint, replayed by wdio's Coding Plan data plane proxy.
  await seedPersistedModelSelection({
    modelId: HIGHSPEED_E2E_MODEL,
    providerId: E2E_BIGMODEL_PLAN_PROVIDER_ID,
    // The old fixture's medium is no longer in the GLM-5.3 catalog and gets stopped by send validation before the draw.
    reasoningLevel: "high",
  });

  await restartIntoWorkspace();
  // Reason: a draft selection initialized before the restart is not overwritten by the Recent seed; the draw case picks the
  // prerequisite Team model through the real menu, avoiding accidentally testing draft preference recovery before the draw. Cold-start preference is covered by its own case.
  // The team menu lays out rows by connection identity, no longer using registry-provider:<id>, otherwise the real team row cannot be found.
  const connectionKey = JSON.stringify([
    "bigmodel",
    HIGHSPEED_E2E_CONNECTION.kind,
    HIGHSPEED_E2E_CONNECTION.productId,
    HIGHSPEED_E2E_CONNECTION.organizationId,
    HIGHSPEED_E2E_CONNECTION.projectId,
  ]);
  const teamSelector = `[data-model-provider-key=${JSON.stringify(connectionKey)}]`;
  // Fix reason: after a Windows CI cold start, the Team Plan entry's project validation (coding-plan-availability) finishes later than the menu
  // opens, so the team row remounts or the menu gets closed: clicking the old element reports "element wasn't found", or it is
  // not clickable within 5s. Re-query the team row every round, and when the menu is already closed, re-expand it through the real entry until the click succeeds.
  await browser.waitUntil(
    async () => {
      const team = $(teamSelector);
      if (await team.isClickable().catch(() => false)) {
        return team.click().then(
          () => true,
          () => false,
        );
      }
      const providerTrigger = $('[data-testid="composer-provider-trigger"]');
      if (await providerTrigger.isClickable().catch(() => false)) {
        if ((await providerTrigger.getAttribute("aria-expanded")) !== "true") {
          await providerTrigger.click().catch(() => undefined);
        }
        return false;
      }
      const modelTrigger = $(`[data-testid="${TID_CHAT_MODEL_SELECT_TRIGGER}"]`);
      if ((await modelTrigger.getAttribute("aria-expanded").catch(() => null)) !== "true") {
        await modelTrigger.click().catch(() => undefined);
      }
      return false;
    },
    { timeout: 30_000, interval: 500, timeoutMsg: `模型菜单没有可点击的团队行: ${connectionKey}` },
  );
  await browser.keys("Escape");
  await switchV4Model(E2E_BIGMODEL_PLAN_PROVIDER_ID, HIGHSPEED_E2E_MODEL, "high");
  await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, HIGHSPEED_E2E_MODEL);
}

/**
 * Send one turn and wait until the reply lands in the timeline and the pane leaves the running state.
 * The prompt must not contain replyToken: timelineText contains user messages, otherwise the moment of sending (the turn not yet running,
 * canStop still false) would be misjudged as complete, and the next turn would be queued as busy input.
 */
export async function sendHighspeedTurnAndWaitCompleted(prompt: string, replyToken: string) {
  if (prompt.includes(replyToken)) {
    throw new Error(`Highspeed turn prompt 不能包含回复标记 ${replyToken}`);
  }
  await sendV4Prompt(prompt);
  await waitForV4TimelineContaining(replyToken);
  await waitForV4Pane(
    (snapshot) => !snapshot.canStop && snapshot.timelineText.includes(replyToken),
    `Highspeed mock turn 完成后 pane 仍处于运行态: ${replyToken}`,
    90000,
  );
}

export async function waitForHighspeedComposer(timeoutMsg: string) {
  await browser.waitUntil(
    async () =>
      browser.execute(() => Boolean(document.querySelector('[data-highspeed-composer="true"]'))),
    { timeout: 30000, timeoutMsg },
  );
}

export async function waitForHighspeedComposerCleared(timeoutMsg: string) {
  await browser.waitUntil(
    async () => browser.execute(() => !document.querySelector('[data-highspeed-composer="true"]')),
    { timeout: 30000, timeoutMsg },
  );
}

// Fix reason: when Windows has "client area animations" off (the default for CI's LocalSystem session), Chromium reports
// prefers-reduced-motion: reduce, and the product by design skips the diffusion Canvas (unmounted right after mounting, the node already
// out of the subtree at the MutationObserver callback), so the diffusion probe never records it. Explicitly emulate no-preference before the probe, restoring the positive control.
async function forceMotionPreference() {
  await browser.electron.execute(async (electron) => {
    const window = electron.BrowserWindow.getAllWindows().find(
      (candidate) => !candidate.isDestroyed() && candidate.isVisible(),
    );
    if (!window) throw new Error("没有可见 Electron 窗口");
    const devtools = window.webContents.debugger;
    if (!devtools.isAttached()) devtools.attach("1.3");
    await devtools.sendCommand("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
    });
  });
}

/** From this moment, record whether the diffusion Canvas ever mounted; judged by added nodes, so even a quick unmount after mounting is recorded. */
export async function startHighspeedEntranceProbe() {
  await forceMotionPreference();
  await browser.execute(() => {
    window.__zcodeHighspeedEntranceProbe?.observer.disconnect();
    const state = { diffusionMounted: false };
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          if (
            node instanceof Element &&
            (node.matches('[data-testid="highspeed-diffusion-canvas"]') ||
              node.querySelector('[data-testid="highspeed-diffusion-canvas"]') !== null)
          ) {
            state.diffusionMounted = true;
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    window.__zcodeHighspeedEntranceProbe = { observer, state };
  });
}

/** Stop the probe and read the entry snapshot: entry style, background stage, whether the model identity was presented, and whether the diffusion Canvas mounted meanwhile. */
export function takeHighspeedEntranceProbe(): Promise<HighspeedEntranceSnapshot> {
  return browser.execute(() => {
    const probe = window.__zcodeHighspeedEntranceProbe;
    probe?.observer.disconnect();
    delete window.__zcodeHighspeedEntranceProbe;
    const surface = document.querySelector<HTMLElement>('[data-highspeed-composer="true"]');
    return {
      diffusionMounted: probe ? probe.state.diffusionMounted : null,
      entrance: surface?.getAttribute("data-highspeed-entrance") ?? null,
      modelIndicatorVisible:
        document.querySelector('[data-highspeed-model-indicator="true"]') !== null,
      phase:
        surface
          ?.querySelector('[data-testid="highspeed-composer-background"]')
          ?.getAttribute("data-phase") ?? null,
    };
  });
}

/**
 * From this moment, record whether the input box ever entered Highspeed: watch both node additions and `data-highspeed-composer`
 * attribute flips, so a quick exit after entering is still recorded, avoiding sampling only at wrap-up and missing a mid-way flash.
 */
export async function startHighspeedComposerProbe() {
  await browser.execute(() => {
    window.__zcodeHighspeedComposerProbe?.observer.disconnect();
    const state = {
      highspeedSeen: document.querySelector('[data-highspeed-composer="true"]') !== null,
    };
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-highspeed-composer="true"]')) state.highspeedSeen = true;
    });
    observer.observe(document.body, {
      attributeFilter: ["data-highspeed-composer"],
      attributes: true,
      childList: true,
      subtree: true,
    });
    window.__zcodeHighspeedComposerProbe = { observer, state };
  });
}

/** Stop the probe; returns null when the probe is missing, and the caller asserting `toBe(false)` avoids a negative assertion passing on empty. */
export function takeHighspeedComposerProbe(): Promise<boolean | null> {
  return browser.execute(() => {
    const probe = window.__zcodeHighspeedComposerProbe;
    probe?.observer.disconnect();
    delete window.__zcodeHighspeedComposerProbe;
    return probe ? probe.state.highspeedSeen : null;
  });
}

export async function waitForHighspeedStatusTag(timeoutMsg: string) {
  await browser.waitUntil(
    async () =>
      browser.execute(() => Boolean(document.querySelector('[data-highspeed-status-tag="true"]'))),
    { timeout: 30000, timeoutMsg },
  );
}

/** Highspeed markers render grouped by turn, so the count is the number of accelerated turns. */
export function countHighspeedStatusTags(): Promise<number> {
  return browser.execute(
    () => document.querySelectorAll('[data-highspeed-status-tag="true"]').length,
  );
}
